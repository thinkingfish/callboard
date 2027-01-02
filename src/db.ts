// SQLite store for Callboard's own state. The review thread stays the record of
// what agents exchanged; this store holds what Callboard decided and observed.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { nowIso } from './clock.ts';
import { assignColors } from './colors.ts';
import { approvedBefore } from './core/document.ts';
import { WITHHELD } from './core/prefs.ts';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * The questions table, under a name: SCHEMA creates it, and relaxQuestions
 * rebuilds an earlier one to it. A question names its task, or, when a
 * delegate asks without one (callboard ask --as A), its workspace.
 */
function questionsTable(name: string): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      TEXT REFERENCES tasks(id),
  client       TEXT,                -- the workspace of a question that names no task; NULL for a task's
  raised_by    TEXT,                -- participant id, or a free name for external sessions and delegates
  text         TEXT NOT NULL,
  status       TEXT NOT NULL,       -- open | answered; a pr-body question also waiting (its review has not converged) | withdrawn (a newer one replaced it)
  answer       TEXT,
  answered_via TEXT,                -- callboard | terminal
  created_at   TEXT NOT NULL,
  answered_at  TEXT,
  kind         TEXT,                -- NULL is a plain question; pr-body carries a document; no-pr is Callboard's
  commit_sha   TEXT,                -- the converged commit a pr-body question was asked for
  text_commit  TEXT,                -- the commit a pr-body question's text was written for: it stays when a later convergence moves commit_sha
  title        TEXT,                -- a pr-body question's PR title
  round        INTEGER,             -- the converged round a no-pr decision was asked for
  context      TEXT,                -- what the question rests on, given apart from it (ask --context)
  approved_doc INTEGER,             -- the document version the developer approved
  CHECK (task_id IS NOT NULL OR client IS NOT NULL)
);`;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A workspace binds each harness to one profile directory. Initiatives inherit
-- the binding; there is no fallback to another workspace's profile.
-- Workspaces were called clients before, and the schema keeps that name: the
-- clients table, each client column, and the 'client' layer of prefs and
-- delegations. A process of an earlier version (a watcher or console still
-- running through an upgrade) shares this database, and reads those names.
CREATE TABLE IF NOT EXISTS clients (
  name           TEXT PRIMARY KEY,
  claude_profile TEXT,
  codex_profile  TEXT,
  fake_profile   TEXT,
  color          TEXT              -- the console's color picked for it, kept (src/colors.ts); workspace.color goes before it
);

-- The names a workspace had before callboard workspace rename: each still
-- names it, until callboard workspace forget frees the name.
CREATE TABLE IF NOT EXISTS former_workspaces (
  name       TEXT PRIMARY KEY,
  client     TEXT NOT NULL REFERENCES clients(name),   -- the workspace as it is called now
  renamed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS initiatives (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  client      TEXT NOT NULL REFERENCES clients(name),
  goal        TEXT NOT NULL DEFAULT '',
  progress    TEXT NOT NULL DEFAULT '',
  progress_at TEXT,
  lifecycle   TEXT NOT NULL DEFAULT 'active',   -- active | archived
  delivery    INTEGER NOT NULL DEFAULT 0,       -- 0 = shadow (predict only), 1 = deliver
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repos (
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  path          TEXT NOT NULL,
  PRIMARY KEY (initiative_id, path)
);

-- For M1 a task is one branch and its review thread.
CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  repo          TEXT NOT NULL,
  branch        TEXT NOT NULL,
  base          TEXT NOT NULL DEFAULT 'main',
  title         TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',   -- a few words shown beside the ID (task name); '' falls back to the title
  origin        TEXT NOT NULL DEFAULT '',
  brief         TEXT NOT NULL DEFAULT '',
  cap           INTEGER,            -- reviewer-round cap override set by the developer
  derived_from  TEXT,               -- the task whose author handed this work off
  created_at    TEXT NOT NULL,
  -- callboard close: a closed task stops ticking and is hidden from the views.
  closed_at     TEXT,
  outcome       TEXT,               -- converged | finished | no-go | abandoned
  close_reason  TEXT,
  -- The latest close's shutdown of the task's sessions. A start with no
  -- finish after it is a close still ending sessions, or one whose process
  -- died; close_progress_at, written before each session it ends, tells
  -- the two apart.
  close_started_at  TEXT,
  close_progress_at TEXT,
  close_finished_at TEXT,
  template      TEXT,               -- the template the task was last planned from
  idea          INTEGER REFERENCES ideas(id), -- the idea it was queued from; an idea has any number of tasks
  held_at       TEXT,               -- held back by the developer (task add --hold, task hold): not [ready] until released
  -- callboard park: the task's sessions end while its work waits, each after
  -- writing a handoff note, and callboard resume starts fresh ones from the
  -- notes. A park asked for (park_requested_at) collects notes until
  -- parked_at, when the sessions have ended. A task whose sessions all ended
  -- without park is parked by the watcher, as lost. A resume after either
  -- ends it; the fields stay, for the resumed sessions' briefings.
  park_requested_at TEXT,
  parked_at     TEXT,
  parked_how    TEXT,               -- park | lost
  park_reason   TEXT,
  park_by       TEXT,               -- developer, or the delegate's agent name
  resumed_at    TEXT,
  -- The skills and plugins its sessions start with turned off (task add
  -- --skills-off/--plugins-off), as JSON lists; read at every launch.
  skills_off    TEXT NOT NULL DEFAULT '[]',
  plugins_off   TEXT NOT NULL DEFAULT '[]',
  -- Its place in its initiative's queue while it has not started, set when
  -- anything in the queue moves (task move, task later). NULL: added since,
  -- so after those with one, by when it was added (src/core/stacks.ts).
  queue_place   INTEGER,
  -- Its PR's place in the merge line of its base branch, set when anything in
  -- that line moves (merge first), and who last moved it: 'developer' or a
  -- delegate's name. NULL: joined since, so after those with a place, by when
  -- the developer first approved its text (src/core/mergeline.ts).
  merge_place   INTEGER,
  merge_place_by TEXT,
  UNIQUE (repo, branch)
);

-- A session's handoff note (callboard handoff-note): where it is, what is
-- committed and what is not, what it was about to do, what it waits on, and
-- what to check first. The fresh session callboard resume starts for the
-- participant gets the note its last session wrote.
CREATE TABLE IF NOT EXISTS handoff_notes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER,            -- the session that wrote it
  text           TEXT NOT NULL,
  at             TEXT NOT NULL,
  given_launch   INTEGER             -- the session its resume briefing went to
);

-- The developer's ideas: work discussed but not yet scheduled, to choose the
-- next work from (callboard idea). Shown as I<id>. An idea is never deleted:
-- a dropped one keeps its reason, so it is not proposed again. Done is the
-- developer's mark, never derived from the idea's tasks.
CREATE TABLE IF NOT EXISTS ideas (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  client          TEXT NOT NULL REFERENCES clients(name),
  initiative      TEXT REFERENCES initiatives(id),
  title           TEXT NOT NULL,     -- one line: what it does for the developer
  brief           TEXT,              -- the brief as text, or
  brief_path      TEXT,              -- the path of a design document that is the brief
  blocker_kind    TEXT NOT NULL DEFAULT 'none', -- none | decision | task | idea | outside
  blocker_ref     TEXT,              -- the task or idea (I<n>) it waits on, for kind task or idea
  blocker         TEXT,              -- what it waits for, in words
  first_discussed TEXT NOT NULL,     -- YYYY-MM-DD
  source          TEXT,              -- where it came from: a conversation, a journal entry, a PR, a review finding
  status          TEXT NOT NULL,     -- proposed | open | done | dropped
  drop_reason     TEXT,
  proposed_by     TEXT,              -- the agent that proposed it; NULL when the developer added it
  parent          INTEGER REFERENCES ideas(id), -- the idea this is a stage of
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- Free-form labels the developer attaches to ideas, any number per idea.
CREATE TABLE IF NOT EXISTS idea_labels (
  idea_id INTEGER NOT NULL REFERENCES ideas(id),
  label   TEXT NOT NULL,
  PRIMARY KEY (idea_id, label)
);

-- The developer's answers to an idea that needed them (callboard idea
-- answer), each with the blocker's text it answered, so the history reads
-- as question and answer. Answering clears the blocker.
CREATE TABLE IF NOT EXISTS idea_answers (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id  INTEGER NOT NULL REFERENCES ideas(id),
  at       TEXT NOT NULL,
  question TEXT,                   -- the blocker's text when it was answered
  answer   TEXT NOT NULL
);

-- Where an initiative may start derived tasks without asking: a remote owner
-- ("github.com/iopsystems") or one repo ("github.com/iopsystems/skills-mcp").
CREATE TABLE IF NOT EXISTS scope (
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  pattern       TEXT NOT NULL,
  PRIMARY KEY (initiative_id, pattern)
);

-- An author's request to continue its task's work in another repo or branch,
-- in a new task with new sessions. The note and inputs are copied at request
-- time and are all the new author receives from the old session.
CREATE TABLE IF NOT EXISTS derivations (
  id             INTEGER PRIMARY KEY,
  at             TEXT NOT NULL,
  source_task    TEXT NOT NULL REFERENCES tasks(id),
  by_participant TEXT,
  repo           TEXT NOT NULL,
  remote         TEXT,              -- normalized origin, e.g. github.com/owner/name
  branch         TEXT NOT NULL,
  base           TEXT NOT NULL,
  title          TEXT NOT NULL DEFAULT '',
  note           TEXT NOT NULL,
  inputs_json    TEXT NOT NULL DEFAULT '[]',
  status         TEXT NOT NULL,     -- proposed | started | rejected
  reason         TEXT,              -- why a proposal waits for the developer
  task_id        TEXT,
  resolved_at    TEXT
);

-- A task that depends on another's work (task add --after, task after), so
-- it waits for it. "Later" alone is a place in the queue (tasks.queue_place).
-- The links between open tasks also make the stacks. A task that has not started is [ready] once every task it waits
-- for has closed or merged, or at once when it waits for none, unless the
-- developer holds it. Callboard never starts it by itself.
CREATE TABLE IF NOT EXISTS task_after (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  after   TEXT NOT NULL REFERENCES tasks(id),
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, after)
);

-- What a task of a stack is to stand on (src/stackwork.ts), a row for each
-- change: the start on the branch of the task below, a new commit there, or
-- its own base once that merged or the link was cleared. The latest row is
-- where it is to stand. A row is settled once GitHub shows it, and until then
-- the rows back to the last settled one say where the branch may still be. A
-- task with no row was never stacked, as every one started before this table.
CREATE TABLE IF NOT EXISTS stack_moves (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  on_task    TEXT REFERENCES tasks(id), -- the task whose branch it builds on; NULL: its own base
  target     TEXT NOT NULL,             -- the commit there it is to stand on
  at         TEXT NOT NULL,
  settled_at TEXT
);

-- The developer's verdict for a reviewer round that carries none.
CREATE TABLE IF NOT EXISTS verdict_overrides (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  n       INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, n)
);

-- One row per role assignment. A task planned from a pair template has an
-- author and a reviewer; one planned from a solo template has a worker.
-- status follows the launch lifecycle:
-- planned -> launching -> running | failed | unconfirmed | ambiguous -> offline
-- -> ended (callboard close ended its session; reopen plans it again).
-- 'external' marks a session Callboard did not launch (shadow mode only).
CREATE TABLE IF NOT EXISTS participants (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id),
  role            TEXT NOT NULL,                 -- author | reviewer | worker
  harness         TEXT NOT NULL,                 -- claude | codex | fake | agy (an advisor only)
  model           TEXT NOT NULL DEFAULT '',
  permission_mode TEXT NOT NULL DEFAULT '',
  worktree        TEXT NOT NULL,
  agent_name      TEXT NOT NULL,
  profile         TEXT NOT NULL DEFAULT '',      -- resolved profile directory
  context_json    TEXT NOT NULL DEFAULT '[]',    -- explicitly supplied context paths
  status          TEXT NOT NULL DEFAULT 'planned',
  adapter         TEXT NOT NULL DEFAULT 'tmux',
  adapter_ref     TEXT,                          -- e.g. tmux session name
  adapter_tag     TEXT,                          -- e.g. tmux session creation stamp
  harness_session TEXT,                          -- harness-reported session id
  verified        INTEGER NOT NULL DEFAULT 0,    -- identity, account, role all match
  state           TEXT NOT NULL DEFAULT 'unknown', -- idle | working | permission | dialog | exited | unknown
  state_at        TEXT,
  last_seen_at    TEXT,
  -- A prompt with no Callboard nonce reached the session: someone typed into
  -- it, and delivery is held until callboard release. No prompt text is kept.
  typed_at        TEXT,                          -- when, per the hook event
  typed_hook      TEXT,                          -- hook_events.spool_name it came from
  hold_since      TEXT,                          -- when the hold in force began (typed_at moves to the latest prompt)
  released_at     TEXT,                          -- prompts reported before this never hold
  dev_released_at TEXT,                          -- the developer's own last release: prompts typed before it never hold, however late reported
  -- The watcher's last pass that saw the session, idle, wait on background
  -- work still making progress: a stop counts from it once that work ends.
  background_live_at TEXT,
  -- 1: Callboard created the worktree; 0: it already existed at launch;
  -- NULL: not recorded (launched before Callboard kept track).
  worktree_created INTEGER,
  UNIQUE (task_id, role)
);

-- Launch intent is written before the adapter is asked to launch, so a crash
-- between the two can be reconciled on restart.
CREATE TABLE IF NOT EXISTS launches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id  TEXT NOT NULL REFERENCES participants(id),
  status          TEXT NOT NULL,   -- requested | started | confirmed | failed | unconfirmed | ambiguous | superseded | ended
  adapter_ref     TEXT NOT NULL,
  harness_session TEXT,
  cause           TEXT,
  prefs           TEXT,            -- the Developer preferences section its briefing carried
  temp_dir        TEXT,            -- the harness's own temp files for this session, removed by close
  requested_by    TEXT,            -- developer | delegate | callboard; NULL: launched before it was recorded
  requested_agent TEXT,            -- the delegate's agent name, when a delegate asked for it
  requested_at    TEXT NOT NULL,
  started_at      TEXT,
  resolved_at     TEXT,
  launcher        TEXT,            -- the process asking for its session, while requested (src/ticklock.ts, processMark)
  start_failures  INTEGER NOT NULL DEFAULT 0, -- how many starts in a row failed before it, which Callboard followed by itself (src/startagain.ts); 0 for one asked for
  place           TEXT             -- where the adapter found its session, opaque to all but the adapter (SessionInfo.place); NULL until it has
);

CREATE TABLE IF NOT EXISTS submissions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  revision       TEXT NOT NULL,
  commit_sha     TEXT NOT NULL,
  inputs_json    TEXT NOT NULL,
  note           TEXT NOT NULL DEFAULT '',
  rounds_before  INTEGER NOT NULL,   -- thread length when submitted
  by_participant TEXT,
  created_at     TEXT NOT NULL,
  warning        TEXT,              -- accepted, but not on the task's branch: shown in attention
  rebase_of      TEXT,              -- submit --rebase-of: the head this revision rebases
  plan           INTEGER NOT NULL DEFAULT 0, -- submit --plan: the revision is a plan, not yet implemented
  carry          TEXT,              -- journal | notes: Callboard's own check accepted the commit, so no reviewer sees it (src/carry.ts)
  carry_round    INTEGER,           -- the converged round whose verdict carries over to it
  carry_from     TEXT,              -- the commit that stood before it, its parent
  carry_note     TEXT               -- what the check saw: the files it accepted, or why it refused
);

-- Rounds as Callboard observed them, with a content hash so an edited round
-- is noticed.
CREATE TABLE IF NOT EXISTS rounds (
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  n          INTEGER NOT NULL,
  agent      TEXT NOT NULL,
  role       TEXT NOT NULL,
  verdict    TEXT,
  commit_sha TEXT NOT NULL,
  hash       TEXT NOT NULL,
  written    TEXT,
  seen_at    TEXT NOT NULL,
  PRIMARY KEY (task_id, n)
);

-- trigger_key makes a handoff idempotent: one handoff per (task, trigger).
CREATE TABLE IF NOT EXISTS handoffs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  trigger_key    TEXT NOT NULL,
  kind           TEXT NOT NULL,     -- first-review | findings | re-review | catch-up | answer, or a follow-up to the author:
                                    -- journal | pr-body | push | private | rebase (a conflicting PR: merge or rebase) | checks | pr-merged
                                    -- park-note: the request for a handoff note before callboard park ends the session
  to_participant TEXT NOT NULL REFERENCES participants(id),
  branch         TEXT NOT NULL,
  round          INTEGER,           -- round this handoff concerns, if any
  base_round     INTEGER NOT NULL,  -- highest round number signed when the handoff was created, or made anew before it was sent; a later round has a higher one
  commit_sha     TEXT,
  round_hash     TEXT,
  prompt         TEXT NOT NULL,
  status         TEXT NOT NULL,     -- pending | sending | sent | uncertain | cancelled
  hold_reason    TEXT,
  prefs          TEXT,              -- preferences appended when sent (the recipient had others, or none)
  launch_id      INTEGER,           -- the launch whose session it was sent to
  created_at     TEXT NOT NULL,
  sending_at     TEXT,
  sent_at        TEXT,
  read_at        TEXT,
  acted_at       TEXT,
  received_at    TEXT,              -- first evidence the recipient received it (a prompt hook, a reply, a read)
  receipt        TEXT,              -- that evidence, in words
  UNIQUE (task_id, trigger_key)
);

${questionsTable('questions')}

-- A question that carries a document (callboard ask --kind pr-body --file):
-- every version of it. Version 1 is the asker's file, copied when the
-- question was raised; a later version is the developer's edit, saved when
-- they answered. path is Callboard's own copy, which the asker reads.
CREATE TABLE IF NOT EXISTS documents (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  version     INTEGER NOT NULL,
  by          TEXT NOT NULL,       -- agent | developer
  source      TEXT,                -- the file the asker named, for version 1
  path        TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (question_id, version)
);

-- A task's pull request, recorded by its author (callboard pr --task T --url)
-- or the developer. The watcher polls it with gh (read-only) and keeps what
-- it last saw here; prompts and attention items follow from these fields.
CREATE TABLE IF NOT EXISTS prs (
  task_id         TEXT PRIMARY KEY REFERENCES tasks(id),
  url             TEXT NOT NULL,
  repo            TEXT NOT NULL,     -- owner/name on GitHub
  number          INTEGER NOT NULL,
  recorded_at     TEXT NOT NULL,
  recorded_by     TEXT,
  state           TEXT,              -- OPEN | MERGED | CLOSED, as gh last reported it
  state_at        TEXT,              -- when Callboard first saw that state
  merged_at       TEXT,
  merge_commit    TEXT,
  head_oid        TEXT,
  base_oid        TEXT,              -- the base branch's tip on GitHub as last polled (not baseRefOid)
  mergeable       TEXT,              -- MERGEABLE | CONFLICTING | UNKNOWN
  checks          TEXT,              -- passing | failing | pending | none, for head_oid
  failing_json    TEXT,              -- [{name, run}] of the failing checks on head_oid
  review_decision TEXT,
  review_at       TEXT,              -- latest human review or comment, or when changes were first requested
  seen_at         TEXT,              -- the developer saw PR activity up to here (callboard pr seen)
  fingerprint     TEXT,              -- what the last poll returned; an unchanged poll changes nothing
  pushed_oid      TEXT,              -- the local origin/<branch> at the last poll: a push polls at once
  polled_at       TEXT,
  due_at          TEXT,              -- no poll before this
  failures        INTEGER NOT NULL DEFAULT 0,
  error           TEXT,              -- the last gh failure, until a poll succeeds
  error_at        TEXT,
  linear_history  TEXT               -- why the repository keeps the base's history linear, read when the PR began to conflict: its author rebases; NULL: merges the base in
);

-- Calls to GitHub made under the tick lock, each a child process of its own
-- that a pass may leave running (src/github.ts): a read until the step that
-- asked has used its answer, a write until its outcome is recorded.
CREATE TABLE IF NOT EXISTS github_calls (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL UNIQUE,
  task_id    TEXT,
  step       TEXT,               -- a write: push | draft | open | body | ready | retarget | comment | merge | dispatch | cancel; NULL: a read
  what       TEXT NOT NULL,      -- in words, for whoever asks what a pass waits on
  ctx_json   TEXT,               -- a write: what it was for
  started_at TEXT NOT NULL
);

-- Runs of the CI check asked for on a PR's branch by callboard ci run
-- (src/cirun.ts), one row a request: the commits it is to test, the run
-- GitHub gave it, and what came of it. A row counts for its head and base only.
CREATE TABLE IF NOT EXISTS ci_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  request      TEXT NOT NULL UNIQUE,  -- the ID in the run's title, by which a run whose answer was lost is found
  repeat_of    INTEGER REFERENCES ci_runs(id),  -- the lost request this one was made again for
  task_id      TEXT NOT NULL REFERENCES tasks(id),
  repo         TEXT NOT NULL,         -- owner/name on GitHub
  branch       TEXT NOT NULL,
  head         TEXT NOT NULL,
  base_ref     TEXT NOT NULL,
  base         TEXT NOT NULL,
  after_task   TEXT,                  -- a stacked run: the task whose PR's head goes into the base first
  after_commit TEXT,
  after_head   TEXT,                  -- a run within a stack: the head of that task's PR, whose commits the branch holds up to after_commit, so nothing goes in first
  after_tree   TEXT,                  -- the tree that gave, as the run's jobs name it
  matched_tip  TEXT,                  -- a stacked run that ended: the first tip seen on base_ref that is exactly what it tested; kept when the branch moves on
  asked_by     TEXT NOT NULL,         -- developer, the delegate, or callboard for one a pass asked for by itself
  asked_at     TEXT NOT NULL,
  sent_at      TEXT,
  run          TEXT,                  -- the Actions run
  attempt      INTEGER,               -- its latest attempt as last read, from 1, and when that began
  attempt_at   TEXT,
  moot         TEXT,                  -- why nobody needs it any more
  cancel_at    TEXT,
  outcome      TEXT,                  -- passed | failed | cancelled | unreadable | lost | refused; NULL: under way
  why          TEXT,
  jobs_json    TEXT,                  -- [ActionsJob] of the run that ended
  ended_at     TEXT,
  reading_at   TEXT,                  -- when the read now under way began
  due_at       TEXT,                  -- no read before this
  error        TEXT,                  -- the last failure to read it, until a read succeeds
  error_at     TEXT                   -- when reads began to fail
);

-- What the tip of a base branch on GitHub is, read once for each tip that a
-- stacked run may have tested ahead (src/cirun.ts, readTip).
CREATE TABLE IF NOT EXISTS base_commits (
  repo         TEXT NOT NULL,     -- owner/name on GitHub, lowercased
  commit_sha   TEXT NOT NULL,
  parents_json TEXT,              -- its parents' ids; NULL: not read
  tree         TEXT,
  tries        INTEGER NOT NULL DEFAULT 0,  -- reads that failed
  due_at       TEXT,              -- no read before this
  PRIMARY KEY (repo, commit_sha)
);

-- Each PR Callboard opened as a draft before the developer approved its title
-- and body, by repository and number: callboard pr replaces a task's row in
-- prs, and this stays. approved_at alone ends the wait for an approval, and is
-- set only on evidence that the approved text is on the PR.
CREATE TABLE IF NOT EXISTS draft_prs (
  repo          TEXT NOT NULL,     -- owner/name on GitHub
  number        INTEGER NOT NULL,
  task_id       TEXT NOT NULL REFERENCES tasks(id),
  url           TEXT NOT NULL,
  own           INTEGER NOT NULL,  -- 1: Callboard opened it; 0: it may have, or someone else did
  body_question INTEGER,           -- the approval whose first edit someone else's text overtook
  opened_at     TEXT NOT NULL,
  approved_at   TEXT,
  PRIMARY KEY (repo, number)
);

-- What Callboard itself published for a task: each push of a converged
-- commit, the PR it opened, each body it set, and each PR it marked ready,
-- one row per attempt. A failed attempt is not tried again until the
-- developer asks (callboard pr retry), and attention shows it with the
-- command to run by hand; one that could not reach GitHub is, at retry_at.
CREATE TABLE IF NOT EXISTS publishes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  step        TEXT NOT NULL,       -- push | draft | open | body | ready | retarget
  commit_sha  TEXT,                -- push: the converged commit pushed; retarget: the commit the task is to stand on
  question_id INTEGER,             -- open, body, ready: the approved PR-body question
  status      TEXT NOT NULL,       -- done | failed
  error       TEXT,
  command     TEXT,                -- failed: what the developer can run by hand
  at          TEXT NOT NULL,
  retry_at    TEXT,                -- failed: when the developer asked Callboard to try again, or when it does by itself
  repo        TEXT,                -- push: owner/name on GitHub, and the branch there
  ref         TEXT,
  confirmed   INTEGER NOT NULL DEFAULT 0, -- push: git said that this push moved the branch; 0 when the commit was only found there
  over_sha    TEXT                 -- push, failed: the commit on GitHub the developer lets a push replace (pr retry --over)
);

-- Whether a commit of a task's branch holds a name the developer marked
-- private (privacy.names), and whether its origin is public. hits_json keeps
-- the names, which are shown only in the developer's unscoped view.
CREATE TABLE IF NOT EXISTS private_checks (
  task_id      TEXT NOT NULL REFERENCES tasks(id),
  commit_sha   TEXT NOT NULL,
  names_key    TEXT NOT NULL,        -- hash of the list checked against; a new list checks again
  remote       TEXT,
  visibility   TEXT NOT NULL,        -- public | private | internal | none | unknown
  why          TEXT,                 -- for unknown: why gh could not tell
  hits_json    TEXT NOT NULL,        -- [{place, name}]
  checked_at   TEXT NOT NULL,
  dismissed_at TEXT,                 -- the developer said it is fine to publish
  read_from    TEXT,                 -- the commit it read from, which origin's base held; '' when it read every commit; NULL in a check from before this was kept
  PRIMARY KEY (task_id, commit_sha)
);

-- Shadow mode: the developer's acknowledgement that a turn's prompt was
-- relayed, keyed by the turn's trigger so it never covers a newer turn.
CREATE TABLE IF NOT EXISTS relays (
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  trigger_key TEXT NOT NULL,
  at          TEXT NOT NULL,
  PRIMARY KEY (task_id, trigger_key)
);

-- The developer has seen that a task converged (callboard ack). Keyed by the
-- converged round, so a task that reopens and converges again is news again.
CREATE TABLE IF NOT EXISTS acks (
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  round      INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  at         TEXT NOT NULL,
  via        TEXT,                -- ack | close; NULL before Callboard recorded it
  by_agent   TEXT,                -- the delegate that acknowledged it; NULL for the developer
  PRIMARY KEY (task_id, round)
);

-- A solo task's worker signalled done (callboard done) with this report.
-- outcome is done, or no-go when the worker could not do the chore; reports
-- from before outcomes existed are done. The developer acknowledges it (ack,
-- or close); a reopen supersedes it, so the task is worked on again until
-- the next report.
CREATE TABLE IF NOT EXISTS reports (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  by_participant TEXT NOT NULL REFERENCES participants(id),
  text           TEXT NOT NULL,
  at             TEXT NOT NULL,
  acked_at       TEXT,
  acked_via      TEXT,             -- ack | close
  superseded_at  TEXT,
  outcome        TEXT NOT NULL DEFAULT 'done' -- done | no-go
);

-- Attention items already pushed through notify-command, by item key, so a
-- restarted watcher never pushes one twice. 'seeded' rows existed when the
-- command was set and were deliberately not pushed.
CREATE TABLE IF NOT EXISTS notified (
  key     TEXT PRIMARY KEY,
  kind    TEXT NOT NULL,
  task_id TEXT,
  at      TEXT NOT NULL,
  how     TEXT NOT NULL              -- pushed | seeded
);

CREATE TABLE IF NOT EXISTS predictions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  at          TEXT NOT NULL,
  rounds      INTEGER NOT NULL,
  next        TEXT NOT NULL,        -- author | reviewer | worker | converged | finished | waiting-on-yao
  agent       TEXT,
  profile     TEXT,
  reason      TEXT NOT NULL,
  key         TEXT NOT NULL,        -- what the prediction rests on; a new row only when it changes
  mark        TEXT,                 -- right | wrong
  mark_reason TEXT,                 -- wrong-role | wrong-account | missed-pause | other
  mark_note   TEXT,
  marked_at   TEXT,
  delivery    INTEGER               -- the initiative's delivery when it was recorded: 0 = shadow, 1 = on
);

-- The developer's preferences (callboard pref). One value per key per layer:
-- global (scope ''), workspace (layer client), initiative, or repo, which is one
-- workspace's own: scope is the repository's address (github.com/owner/name),
-- or its folder's path while it has no origin (src/repository.ts).
-- Only the developer's CLI writes here; agent signals never touch it.
CREATE TABLE IF NOT EXISTS prefs (
  layer      TEXT NOT NULL,         -- global | client (a workspace) | initiative | repo
  client     TEXT NOT NULL DEFAULT '', -- repo: the workspace whose it is; '' on a row from before that, which only an earlier version reads
  scope      TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  set_at     TEXT NOT NULL,
  because    TEXT,                  -- why the developer chose it: theirs to read alone, never in a prompt, an event, or a push
  kept_at    TEXT,                  -- a policy (NEEDS_REASON): when they last looked at it and kept it
  revisit_at TEXT,                  -- a policy: when attention asks to look at it again; NULL: never
  basis_json TEXT,                  -- a policy: what Callboard knew when it was set or kept (src/policy.ts)
  PRIMARY KEY (layer, client, scope, key)
);

-- The address each folder's repository had when Callboard first saw it in a
-- workspace, or when the developer last confirmed it (src/repository.ts).
-- A folder with no origin has no row. One whose first address had preferences
-- already has its own path here, until the developer confirms that address.
CREATE TABLE IF NOT EXISTS repo_folders (
  client  TEXT NOT NULL,
  path    TEXT NOT NULL,
  address TEXT NOT NULL,
  confirmed_at TEXT,                -- when the developer confirmed it over an earlier address: what ran in the folder before that was another repository's; NULL: it had no earlier one
  PRIMARY KEY (client, path)
);

-- A launch held because the machine is short of memory (or at the session
-- limit). The participant keeps its status; the watcher starts the oldest
-- waiting launch once the thresholds are met, and start --force starts it
-- at once. Closing the task drops the row. Or one whose session failed to
-- start, which is started again after a pause (src/startagain.ts).
CREATE TABLE IF NOT EXISTS launch_waits (
  participant_id TEXT PRIMARY KEY REFERENCES participants(id),
  since          TEXT NOT NULL,
  via            TEXT NOT NULL,     -- start | retry | derive
  requested_by   TEXT,              -- who asked for it, as launches.requested_by; the launch carries it on
  requested_agent TEXT,
  reason         TEXT NOT NULL,     -- why it waits, as of checked_at
  checked_at     TEXT NOT NULL,
  short_since    TEXT,              -- since when a shortage (memory, pressure) has held it, as each pass finds; NULL while only the session limit does, or nothing
  not_before     TEXT,              -- when the pause after a failed start is over; NULL for any other wait
  failures       INTEGER NOT NULL DEFAULT 0 -- how many starts in a row failed before it
);

-- What the watcher's sweep found that Callboard does not track: tmux
-- sessions named like Callboard's that this database never launched, and
-- large temp directories. Replaced on every sweep; listed as [cleanup].
CREATE TABLE IF NOT EXISTS cleanup_findings (
  key      TEXT PRIMARY KEY,
  kind     TEXT NOT NULL,           -- session | temp | tests
  subject  TEXT NOT NULL,           -- session name or path
  size     INTEGER,                 -- bytes: resident memory of a session, disk use of a path
  detail   TEXT NOT NULL,
  client   TEXT,                    -- the workspace it belongs to, when Callboard knows; NULL otherwise
  found_at TEXT NOT NULL             -- first found; kept by every sweep that still finds it
);

-- Docs tasks (a template with docs set). A repository the task reads but
-- never changes (task add --track). rev is what the developer named, NULL
-- for the default branch; pinned is the commit it resolved to when the task
-- was first planned, and every session reads that commit.
CREATE TABLE IF NOT EXISTS tracked (
  task_id   TEXT NOT NULL REFERENCES tasks(id),
  repo      TEXT NOT NULL,           -- repository root
  rev       TEXT,
  paths     TEXT NOT NULL DEFAULT '', -- comma-separated paths the docs describe; '' for the whole repository
  pinned    TEXT,
  pinned_at TEXT,
  PRIMARY KEY (task_id, repo)
);

-- Each session's detached, read-only worktree of a tracked repository.
CREATE TABLE IF NOT EXISTS tracked_worktrees (
  participant_id TEXT NOT NULL REFERENCES participants(id),
  repo           TEXT NOT NULL,
  path           TEXT NOT NULL,
  rev            TEXT NOT NULL,
  created        INTEGER NOT NULL,   -- 1: Callboard created it, so close may remove it
  PRIMARY KEY (participant_id, repo)
);

-- The readers a docs task is written for, each with a goal, in the
-- developer's words: "a new user who wants to run a first review exchange".
CREATE TABLE IF NOT EXISTS readers (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  n       INTEGER NOT NULL,
  text    TEXT NOT NULL,
  PRIMARY KEY (task_id, n)
);

-- A skill a session invoked. observed: the harness's own record (a Claude
-- hook, a Codex rollout); read: a Codex session read the skill's SKILL.md with
-- a shell command; declared: the session named it in a round or a submission
-- note. source identifies the record, so a pass never counts
-- one twice.
CREATE TABLE IF NOT EXISTS skill_uses (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER,
  skill          TEXT NOT NULL,
  how            TEXT NOT NULL,      -- observed | read | declared
  source         TEXT NOT NULL,
  at             TEXT NOT NULL,
  UNIQUE (participant_id, source, skill)
);

-- A docs task's checks, cached by what they checked. kind is behavior-change
-- (subject: a commit; called text-only before), scope (subject: S<id>), or
-- skills (subject: S<id> or round:<n>). detail is what failed, as attention
-- shows it.
CREATE TABLE IF NOT EXISTS docs_checks (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind    TEXT NOT NULL,
  subject TEXT NOT NULL,
  ok      INTEGER NOT NULL,
  detail  TEXT NOT NULL,
  at      TEXT NOT NULL,
  identity TEXT,                     -- no longer written: an acceptance now covers files (problems)
  problems TEXT,                     -- a failed behavior-change check's files, as JSON [{path, text}]
  PRIMARY KEY (task_id, kind, subject)
);

-- The developer's decision on a failed check (callboard verdict <task>
-- behavior-change accept|reject, stored as accept|return, or skills accept|return).
CREATE TABLE IF NOT EXISTS docs_decisions (
  task_id  TEXT NOT NULL REFERENCES tasks(id),
  kind     TEXT NOT NULL,
  subject  TEXT NOT NULL,
  decision TEXT NOT NULL,            -- accept | return
  note     TEXT,
  at       TEXT NOT NULL,
  PRIMARY KEY (task_id, kind, subject)
);

-- What a converged docs task's docs were checked against: each tracked
-- repository's pinned commit, recorded when Callboard saw the convergence.
CREATE TABLE IF NOT EXISTS docs_checked (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  repo    TEXT NOT NULL,
  rev     TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round, repo)
);

-- Each convergence of a docs task Callboard saw, with or without tracked
-- repositories: the developer's read of it is recorded against the round.
CREATE TABLE IF NOT EXISTS docs_converged (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round)
);

-- The developer's read of a converged docs task: did it help the readers it names?
CREATE TABLE IF NOT EXISTS docs_reads (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  helped  TEXT NOT NULL,             -- yes | partly | no
  note    TEXT,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round)
);

-- The developer's delegations (callboard delegate): an agent, named as it
-- passes --as or as a launched session's agent name, may take the developer
-- actions of one kind for the work of one workspace: all of it, one initiative,
-- or one repository. Only the developer's CLI writes here.
CREATE TABLE IF NOT EXISTS delegations (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  agent  TEXT NOT NULL,
  kind   TEXT NOT NULL,              -- converged | ready | own-holds | cleanup | park | tests | messages
  layer  TEXT NOT NULL,              -- client (a workspace) | initiative | repo
  scope  TEXT NOT NULL,              -- the workspace, initiative id, or repository root
  client TEXT NOT NULL,              -- the workspace whose work it covers
  set_at TEXT NOT NULL,
  UNIQUE (agent, kind, layer, scope, client)
);

-- A delegate's status line for a task (callboard note), shown on its
-- delegated attention items. An item with none for delegate-stale minutes
-- is the developer's again; good_until (note --until) holds the items the
-- note was posted on until then, and delegate-stale counts from it.
CREATE TABLE IF NOT EXISTS delegate_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  agent      TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         TEXT NOT NULL,
  good_until TEXT
);

-- A standing instruction the developer gave a delegate, beyond the
-- delegation kinds (callboard instruction): a grant, a rule, a preference, or
-- a fact about the developer's setup, per workspace and delegate. Only the
-- developer, or the delegate quoting the developer, changes it; each change is
-- in standing_log. In force while not ended, not expired, and, when it names
-- tasks, while one of them is open (src/core/standing.ts).
CREATE TABLE IF NOT EXISTS standing (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  agent       TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- grant | rule | preference | setup
  topic       TEXT NOT NULL,
  text        TEXT NOT NULL,
  source      TEXT NOT NULL,         -- the developer's words it came from
  source_on   TEXT NOT NULL,         -- the day they said them, YYYY-MM-DD
  ends_at     TEXT,                  -- an expiry, or NULL
  tasks_json  TEXT NOT NULL DEFAULT '[]', -- "these tasks only": the task IDs, or []
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  ended_at    TEXT,                  -- revoked or retired by hand
  ended_by    TEXT                   -- developer, or the agent's name
);

CREATE TABLE IF NOT EXISTS standing_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  standing_id INTEGER NOT NULL REFERENCES standing(id),
  action      TEXT NOT NULL,         -- add | change | end
  by          TEXT NOT NULL,         -- developer, or the agent's name
  because     TEXT NOT NULL,         -- why: the developer's words, as the delegate quotes them
  before      TEXT,                  -- the instruction as JSON, before the change
  after       TEXT,                  -- and after it
  at          TEXT NOT NULL
);

-- Each time a delegate acted under a standing instruction (callboard
-- instruction use): the counts show which grants recur.
CREATE TABLE IF NOT EXISTS standing_uses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  standing_id INTEGER NOT NULL REFERENCES standing(id),
  agent       TEXT NOT NULL,
  task_id     TEXT REFERENCES tasks(id), -- NULL: a use that concerns no task
  note        TEXT,
  at          TEXT NOT NULL
);

-- A delegate's working notes (callboard worknote): what it follows and why.
CREATE TABLE IF NOT EXISTS worknotes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  agent       TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- waiting | promise | check | note
  task_id     TEXT REFERENCES tasks(id),
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  done_at     TEXT,
  done_note   TEXT
);

-- Each handoff a delegate took (callboard delegate handoff --as A, without
-- --peek), with what it saw: the instructions not in force and the questions
-- answered, as JSON {"stopped": [ids], "answered": [ids]}. The next one lists
-- those it did not see, whatever their times.
CREATE TABLE IF NOT EXISTS delegate_handoffs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  agent       TEXT NOT NULL,
  at          TEXT NOT NULL,
  seen        TEXT NOT NULL
);

-- The files a question that names no task carries (callboard ask --as A
-- --file F): Callboard's read-only copy of each, as it was when asked.
CREATE TABLE IF NOT EXISTS question_files (
  question_id INTEGER NOT NULL REFERENCES questions(id),
  n           INTEGER NOT NULL,
  source      TEXT NOT NULL,         -- the path the asker named
  path        TEXT NOT NULL,         -- Callboard's copy
  text        TEXT NOT NULL,
  PRIMARY KEY (question_id, n)
);

-- The developer took a delegated attention item back (callboard delegated
-- take): it is the developer's again until the delegate posts a status on
-- the task after this time. Keyed by the item, so a new item is delegated.
CREATE TABLE IF NOT EXISTS take_backs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  task_id  TEXT NOT NULL,             -- '-' for an item of no task
  agent    TEXT NOT NULL,
  at       TEXT NOT NULL
);

-- The developer has read a change to a round (callboard ack): the
-- round-changed event acknowledged. A later change is a new event, listed again.
CREATE TABLE IF NOT EXISTS round_change_acks (
  event_id INTEGER PRIMARY KEY,
  task_id  TEXT NOT NULL REFERENCES tasks(id),
  at       TEXT NOT NULL
);

-- A delegate announced it is about to type into a session (callboard
-- typing): the typed hold that follows is the delegate's to release.
-- released_at: the session was released after it. What was typed between the
-- two never holds, though Callboard hears of it later.
CREATE TABLE IF NOT EXISTS typing_claims (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  agent          TEXT NOT NULL,
  at             TEXT NOT NULL,
  released_at    TEXT
);

-- A message a delegate typed into a session with callboard say. Its marker,
-- [callboard say M<id>], tells the session's prompt hook that the delegate
-- typed it, not the developer. received_at and receipt: the evidence that
-- the session submitted it.
CREATE TABLE IF NOT EXISTS says (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER NOT NULL,
  agent          TEXT NOT NULL,
  text           TEXT NOT NULL,
  at             TEXT NOT NULL,
  received_at    TEXT,
  receipt        TEXT
);

-- A message an agent asked Callboard to deliver to another task's session in
-- its workspace (callboard message send, src/message.ts), X<id>. The
-- developer, or a delegate, delivers it, edited or not, or declines it; the handoff
-- (kind message) carries it to the target, and another (kind
-- message-outcome) tells the sender. decided_by is 'developer', or the
-- delegate's name, which is never that. The sessions are named, not
-- referenced: a planned target may be replanned away or its task
-- discarded, and the message stays, settled, with the target as it was.
-- spool_name is the signal's entry, so a replay records it once.
CREATE TABLE IF NOT EXISTS messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id          TEXT NOT NULL REFERENCES tasks(id),        -- the sender's task
  from_participant TEXT NOT NULL,
  to_participant   TEXT NOT NULL,
  to_agent         TEXT NOT NULL,     -- the target's agent when it was sent
  spool_name       TEXT UNIQUE,
  text             TEXT NOT NULL,     -- as the sender wrote it
  sent_text        TEXT,              -- the edit of whoever delivered it; NULL for the sender's text
  status           TEXT NOT NULL,     -- open | delivering | delivered | declined | undelivered
  reason           TEXT,              -- a decline's reason, or why it was not delivered
  decided_by       TEXT,
  decided_at       TEXT,
  handoff_id       INTEGER,           -- the handoff that carries it to the target
  outcome_handoff  INTEGER,           -- the handoff that tells the sender
  created_at       TEXT NOT NULL,
  settled_at       TEXT
);

-- The advisor (src/advisor.ts): one standing session per workspace that briefs
-- the developer on each converged change. Its
-- participant lives in a task of its own, in an initiative of its own whose
-- lifecycle is 'advisor', so every view of active work leaves it out.
--
-- A briefing for one convergence of a task. The text is the developer's and
-- lives only while the task is open: close deletes it (text NULL,
-- deleted_at), and keeps the row, so how often briefings were read and
-- questioned stays on record.
CREATE TABLE IF NOT EXISTS briefings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  round       INTEGER NOT NULL,      -- the converged round it briefs
  commit_sha  TEXT NOT NULL,
  client      TEXT NOT NULL,
  status      TEXT NOT NULL,         -- queued | briefing | written | failed | off | skipped (the rules gave the change no read)
  reason      TEXT,                  -- failed, off, or why a queued one waits: in words
  advisor     TEXT,                  -- the advisor's participant id
  launch_id   INTEGER,               -- the session that wrote it
  case_dir    TEXT,                  -- the case file Callboard wrote for it
  checkout    TEXT,                  -- the detached worktree of the converged commit the advisor reads
  text        TEXT,
  created_at  TEXT NOT NULL,
  started_at  TEXT,
  written_at  TEXT,
  done_at     TEXT,                  -- its session's turn ended after it was written: its memory updates are in
  read_at     TEXT,                  -- the developer first read it (callboard briefing show)
  last_read_at TEXT,                 -- and last read it
  deleted_at  TEXT,
  depth       TEXT,                  -- short | normal | deep: what the advisor chose for one written while a briefing had a depth
  reads       INTEGER NOT NULL DEFAULT 0, -- how many times the developer read it
  docs_note   TEXT,                  -- the advisor's "for the docs" note: an idea's brief, proposed at close
  docs_none   TEXT,                  -- or why it had nothing for the docs
  docs_idea   INTEGER,               -- the idea close proposed from docs_note
  docs_dropped TEXT,                 -- or why close did not propose it
  audience    TEXT,                  -- pr: written under the prompt that says Callboard posts it on the PR; NULL: for the developer alone
  posted_at   TEXT,                  -- Callboard posted it as a comment on the task's PR
  posted_url  TEXT,                  -- that comment
  post_error  TEXT,                  -- or why the last attempt did not post it, in words
  post_attempts INTEGER NOT NULL DEFAULT 0, -- failed attempts to post it
  post_retry_at TEXT,                -- when the next attempt may go; NULL after a failure: held until callboard pr retry
  brief       TEXT,                  -- one written while it summed up the change: that summary, for the digest; kept when the text is deleted
  flagged     TEXT,                  -- what it says to the developer, for the digest: kept too
  disagrees   INTEGER,               -- 1: it says where the advisor disagrees; NULL: written while a briefing had other sections
  bigger      INTEGER,               -- 1: it gives a bigger picture
  words       INTEGER,               -- its length, kept when the text is deleted
  asked_by    TEXT,                  -- developer: they asked for it; NULL: Callboard started it at the convergence
  why         TEXT,                  -- why the change was read or skipped, in words (src/core/routing.ts)
  sampled     INTEGER NOT NULL DEFAULT 0, -- 1: a skipped change picked to be read anyway
  UNIQUE (task_id, round)
);

-- The advisor's questions to a task's author: while it prepares a briefing
-- (briefing_id, and the section it served), or while it answers the
-- developer's question in the console (consult_id) or checks the developer's
-- edited PR body (check_id); and the author's answer.
CREATE TABLE IF NOT EXISTS advisor_questions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  briefing_id INTEGER REFERENCES briefings(id),
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  section     TEXT,
  text        TEXT NOT NULL,
  asked_by    TEXT NOT NULL,         -- the advisor's participant id
  asked_at    TEXT NOT NULL,
  answer      TEXT,
  answered_by TEXT,                  -- the author's participant id, or developer
  answered_at TEXT,
  consult_id  INTEGER,
  check_id    INTEGER
);

-- What each of a workspace's advisor sessions serves. The advisors are a pool
-- (advisor.max-sessions): each slot is a participant in a task of its own,
-- and each session serves one briefing or one item's conversation. A later
-- question on the same task, or on the same idea, goes to it while it lives.
-- One row per slot, replaced when a fresh session starts in it.
CREATE TABLE IF NOT EXISTS advisor_sessions (
  participant TEXT PRIMARY KEY REFERENCES participants(id),
  client      TEXT NOT NULL,
  task_id     TEXT,                  -- the task whose case it reads; NULL for an idea's conversation
  item        TEXT NOT NULL,         -- what it started for: briefing:<task>, or a conversation's item
  case_dir    TEXT,
  checkout    TEXT,
  commit_sha  TEXT,                  -- the commit its checkout holds
  round       INTEGER,               -- the review round of that commit, 0 when none converged at it
  assigned_at TEXT NOT NULL,
  launch_id   INTEGER                -- its session; NULL until the launch is made
);

-- The developer's questions to the advisor about something they read in the
-- console (callboard advisor consult): a briefing, a solo task's report, a
-- PR body, an idea, or a task's brief, named as kind:id. Kept with the item:
-- a task's are deleted when the task closes (text NULL, deleted_at).
CREATE TABLE IF NOT EXISTS advisor_consults (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  item        TEXT NOT NULL,         -- briefing:<task> | report:R<n> | pr-body:Q<n> | idea:I<n> | brief:<task>
  task_id     TEXT,                  -- the item's task, if it has one
  question    TEXT,
  asked_at    TEXT NOT NULL,
  status      TEXT NOT NULL,         -- waiting | answered | failed
  reason      TEXT,                  -- why it failed, or what it waits for
  advisor     TEXT,                  -- the advisor participant it went to
  launch_id   INTEGER,               -- the session it went to
  answer      TEXT,
  answered_at TEXT,
  deleted_at  TEXT
);

-- The advisor's check of a PR body the developer edited and approved: each
-- claim against what it learned. The approval waits for it; with no
-- findings it goes to the author at once.
CREATE TABLE IF NOT EXISTS advisor_checks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  task_id     TEXT NOT NULL,
  version     INTEGER NOT NULL,      -- the developer's version of the body (documents.version)
  comment     TEXT NOT NULL DEFAULT '',  -- the developer's note that goes with the approval
  status      TEXT NOT NULL,         -- waiting | clean | findings | failed | replaced
  reason      TEXT,
  advisor     TEXT,
  launch_id   INTEGER,
  findings    TEXT,                  -- Markdown: one list item per finding, each starting with its kind
  count       INTEGER,
  requested_at TEXT NOT NULL,
  done_at     TEXT,
  decision    TEXT,                  -- sent (nothing found: approved at once) | anyway (approved despite it) | revised (a new body replaced it)
  decided_at  TEXT,
  purpose     TEXT NOT NULL DEFAULT 'edit', -- edit: the developer's edited body, before its approval goes; look: the author's text, which holds nothing
  read_at     TEXT,                  -- the developer first read a look's findings
  briefing_id INTEGER,               -- the briefing the approval named, kept until the approval goes
  second      INTEGER NOT NULL DEFAULT 0 -- 1: a look at whether the author's fixes of the advisor's points hold, and at what changed since
);

-- The advisor's points the author was asked to answer before the developer is
-- asked to approve the PR's text: one batch a task (src/points.ts). What
-- became of each. A finding that came too late to be sent has no row until
-- the author answers it; its sent_at is when it was found. A fix counts once
-- fixed_at is set: the question it was shown beside carried what fixes it.
CREATE TABLE IF NOT EXISTS advisor_points (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,  -- B<n>.<i> of a briefing, K<n>.<i> of a look
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  question_id INTEGER NOT NULL REFERENCES questions(id), -- the question whose wait the batch closed, and whose text the points were made on
  commit_sha  TEXT NOT NULL,         -- the commit the point was made on
  text        TEXT,                  -- NULL once the task closed
  sent_at     TEXT NOT NULL,
  kept        INTEGER,               -- NULL until answered; 1: the author keeps it as it is; 0: they say it is fixed
  fix_commit  TEXT,                  -- by this commit
  fix_text    INTEGER NOT NULL DEFAULT 0, -- 1: by the next text
  answer      TEXT,                  -- how, or why not
  answered_by TEXT,
  answered_at TEXT,
  fixed_at    TEXT,
  late        INTEGER NOT NULL DEFAULT 0 -- 1: found too late to be sent, and answered all the same: no question waits for it, and no second read is of it
);

-- The advisor's page about a whole stack (src/overview.ts): one for the open
-- tasks of a workspace that links join, kept until the last of them closes.
-- work is the one update under way: due until a session has it, then given.
-- It is due by itself at most once an hour, and nothing waits for it.
CREATE TABLE IF NOT EXISTS overviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT, -- O<n>
  client       TEXT NOT NULL REFERENCES clients(name),
  status       TEXT NOT NULL DEFAULT 'open', -- open | replaced (a link joined it to an older one) | ended
  replaced_by  INTEGER REFERENCES overviews(id),
  created_at   TEXT NOT NULL,
  ended_at     TEXT,
  shape        TEXT NOT NULL DEFAULT '', -- the members, links, briefs, and converged plans, as a hash
  shape_at     TEXT NOT NULL,         -- when that last changed
  shape_from   TEXT,                  -- the first such change no session was started for
  taken_links  TEXT,                  -- the members and links the overview was last written or kept for
  work         TEXT,                  -- NULL: none; due; given
  why          TEXT,                  -- first | changed | asked | briefing
  due_at       TEXT,
  reason       TEXT,                  -- what it waits for, or why the last one came to nothing
  advisor      TEXT,
  launch_id    INTEGER,
  case_task    TEXT,                  -- the member whose case the session reads
  given_at     TEXT,
  own_at       TEXT,                  -- when a session was last started for it alone, for the hourly limit
  tries        INTEGER NOT NULL DEFAULT 0, -- the sessions that ended on this update without an answer
  read_version INTEGER,               -- the version the developer read last
  read_at      TEXT
);

-- A stack's members, those that closed too, in the order they joined. What
-- each is now (its change as a patch ID, so a clean rebase changes nothing),
-- and what of it a session took in; they differ while the overview is behind.
CREATE TABLE IF NOT EXISTS overview_tasks (
  overview_id  INTEGER NOT NULL REFERENCES overviews(id),
  task_id      TEXT NOT NULL,
  place        INTEGER NOT NULL,
  seen         TEXT,                  -- what of its submissions and rounds commit_sha was read from
  commit_sha   TEXT,                  -- its latest converged commit, or else the latest submitted
  converged    INTEGER NOT NULL DEFAULT 0,
  change_id    TEXT,
  plan_id      INTEGER,               -- its latest plan submission
  plan_agreed  INTEGER NOT NULL DEFAULT 0, -- 1: its review converged
  taken_brief  TEXT,
  taken_plan   INTEGER,
  taken_change TEXT,
  briefing_id  INTEGER,               -- the last briefing after which the overview was checked, or was to be
  owes         INTEGER NOT NULL DEFAULT 0, -- 1: that briefing's session was gone, so an update is to take the change in
  PRIMARY KEY (overview_id, task_id)
);

CREATE TABLE IF NOT EXISTS overview_versions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  overview_id  INTEGER NOT NULL REFERENCES overviews(id),
  n            INTEGER NOT NULL,
  text         TEXT,                  -- NULL once the overview ended
  svg          TEXT,
  why          TEXT NOT NULL,         -- one sentence from its author on what changed
  written_by   TEXT NOT NULL,
  briefing_id  INTEGER,               -- the briefing after which its author checked it
  at           TEXT NOT NULL,
  UNIQUE (overview_id, n)
);

-- What a session was given of a stack to answer from (V<n>): only that counts
-- as taken in, whatever changed since. Deleted with the overview's text.
CREATE TABLE IF NOT EXISTS overview_readings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT, -- V<n>
  overview_id  INTEGER NOT NULL REFERENCES overviews(id),
  version      INTEGER NOT NULL,      -- the version it was given, 0 for none
  participant  TEXT NOT NULL,
  links        TEXT NOT NULL,
  members      TEXT NOT NULL,         -- JSON: id, brief, plan, change, and whether the index showed it whole
  at           TEXT NOT NULL
);

-- The advisor's memory of the developer and the project, per workspace: never
-- code, never a change's details. Only the workspace's memory-maker changes
-- it, from the advisors' proposals (advisor_proposals); each change is in
-- advisor_memory_log with what prompted it and the proposals behind it.
CREATE TABLE IF NOT EXISTS advisor_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  kind        TEXT NOT NULL,         -- understands | decision | asks | depth | project
  topic       TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  removed_at  TEXT,
  source      TEXT NOT NULL DEFAULT 'advisor'  -- developer: its text rests on the developer's own words, which only their word changes
);

-- A change to the memory an advisor session proposes: a note to add, change
-- (note_id), or remove (action remove), with what prompted it. The workspace's
-- memory-maker settles each, in order: applied by the changes that cite it
-- (advisor_change_proposals), or declined with why.
CREATE TABLE IF NOT EXISTS advisor_proposals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  action      TEXT NOT NULL,         -- add | change | remove
  note_id     INTEGER,               -- the note it changes or removes
  seen_change INTEGER,               -- the note's latest change when it was proposed: what the advisor read
  kind        TEXT,
  topic       TEXT,
  text        TEXT,
  because     TEXT NOT NULL,         -- what prompted it, in the advisor's words
  source      TEXT NOT NULL,         -- advisor (its own inference) | developer (the developer told it so)
  words       TEXT,                  -- the developer's own words, quoted, when source is developer
  proposed_by TEXT NOT NULL,         -- the advisor participant
  launch_id   INTEGER,
  task_id     TEXT,
  item        TEXT,                  -- what the proposing session served
  briefing_id INTEGER,               -- the briefing it wrote, if it was one
  proposed_at TEXT NOT NULL,
  status      TEXT NOT NULL,         -- waiting | applied | declined
  taken_by    INTEGER,               -- the memory-maker launch it was given to
  taken_at    TEXT,
  settled_at  TEXT,
  settled_by  INTEGER,               -- the memory-maker launch that settled it
  declined    TEXT                   -- why it was declined
);

-- The memory signals (propose, remember, forget, decline) already ingested,
-- each written with what it did: a spool entry replayed after a crash
-- between that and its removal does nothing again.
CREATE TABLE IF NOT EXISTS advisor_memory_signals (
  spool_name TEXT PRIMARY KEY,
  at         TEXT NOT NULL
);

-- Which proposals each change to the memory settled.
CREATE TABLE IF NOT EXISTS advisor_change_proposals (
  change_id   INTEGER NOT NULL REFERENCES advisor_memory_log(id),
  proposal_id INTEGER NOT NULL REFERENCES advisor_proposals(id),
  PRIMARY KEY (change_id, proposal_id)
);

CREATE TABLE IF NOT EXISTS advisor_memory_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  note_id     INTEGER NOT NULL REFERENCES advisor_notes(id),
  action      TEXT NOT NULL,         -- add | change | remove
  before      TEXT,
  after       TEXT,
  prompted_by TEXT NOT NULL,         -- what prompted it, in the advisor's words
  task_id     TEXT,                  -- the briefing's task, when a briefing prompted it
  launch_id   INTEGER,
  at          TEXT NOT NULL,
  item        TEXT,                  -- what the session that changed it served: briefing:<task>, or a conversation's item
  briefing_id INTEGER                -- the briefing that session wrote, if it was one
);

-- The writer (src/writer.ts): one standing docs session per workspace, in a
-- task and initiative of its own whose lifecycle is 'writer'. It takes its
-- inputs one at a time, oldest first, and for each either starts a docs task
-- or closes it with the reason.
--
-- One input: a docs idea of the workspace, drift in a tracked repository, or
-- the developer's request (callboard writer ask).
CREATE TABLE IF NOT EXISTS writer_inputs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- idea | drift | request
  idea_id     INTEGER,               -- idea: the idea; a drift or request the writer tasked: the idea it filed
  repo        TEXT,                  -- drift: the tracked repository
  from_rev    TEXT,                  -- drift: its default branch was checked at this commit
  to_rev      TEXT,                  -- drift: and has moved to this one
  text        TEXT NOT NULL,         -- request: the developer's words; drift: what changed, and the docs that cite it; idea: its title
  status      TEXT NOT NULL,         -- waiting | working | tasked | closed | failed | dismissed
  reason      TEXT,                  -- closed: why nothing needs to change; failed or dismissed: why it failed; waiting or working: what it waits on
  task_id     TEXT,                  -- tasked: the docs task it started
  launch_id   INTEGER,               -- the writer's session that took it
  created_at  TEXT NOT NULL,
  started_at  TEXT,
  decided_at  TEXT,
  done_at     TEXT,                  -- its session's turn ended after the decision: its memory updates are in
  reopens     INTEGER NOT NULL DEFAULT 0, -- closed by Callboard because its idea stopped qualifying (label off, a blocker): the idea enters again once it qualifies
  cancelled   INTEGER NOT NULL DEFAULT 0, -- closed by Callboard, not decided by the writer: its session's turn end, whenever it was, completes it
  start_failures INTEGER NOT NULL DEFAULT 0, -- its sessions that failed to start, since it was queued or the developer last retried it
  retry_at    TEXT                   -- waiting after a failed start: Callboard starts it again from then on
);

-- Each session of the writer and the input it was given: a signal or a note
-- from it is read against that input, even after a restart gave the input to
-- a fresh session.
CREATE TABLE IF NOT EXISTS writer_sessions (
  launch_id   INTEGER PRIMARY KEY REFERENCES launches(id),
  input_id    INTEGER NOT NULL REFERENCES writer_inputs(id)
);

-- Each question the writer asked the developer, and the input it was on:
-- a fresh session for that input reads its questions and answers, and no other's.
CREATE TABLE IF NOT EXISTS writer_questions (
  question_id INTEGER PRIMARY KEY REFERENCES questions(id),
  input_id    INTEGER NOT NULL REFERENCES writer_inputs(id)
);

-- The repositories a writer checks for drift: each one a task of the workspace
-- changed (its PR merged there), from that merge on, and each the developer
-- added (callboard writer track); untracked_at when the developer stopped it.
CREATE TABLE IF NOT EXISTS writer_repos (
  client      TEXT NOT NULL,
  repo        TEXT NOT NULL,         -- the repository's root, as tasks name it
  why         TEXT NOT NULL,         -- merged | added
  task_id     TEXT,                  -- merged: the first task whose PR merged there
  since       TEXT NOT NULL,
  checked_rev TEXT,                  -- the default branch's commit drift was last checked against
  checked_at  TEXT,
  result      TEXT,                  -- the last check, in words
  untracked_at TEXT,
  PRIMARY KEY (client, repo)
);

-- The writer's memory, per workspace: the docs' structure, voice, readers, and
-- the developer's decisions about them. Only the writer changes it; each
-- change is in writer_memory_log with what prompted it.
CREATE TABLE IF NOT EXISTS writer_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  kind        TEXT NOT NULL,         -- structure | voice | readers | decision
  topic       TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  removed_at  TEXT
);

CREATE TABLE IF NOT EXISTS writer_memory_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  note_id     INTEGER NOT NULL REFERENCES writer_notes(id),
  action      TEXT NOT NULL,         -- add | change | remove
  before      TEXT,
  after       TEXT,
  prompted_by TEXT NOT NULL,         -- what prompted it, in the writer's words
  input_id    INTEGER,               -- the input its session served
  launch_id   INTEGER,
  at          TEXT NOT NULL
);

-- The daily digest (src/digest.ts): one per workspace and day with something
-- to report, written once the day's cut (digest.at) has passed and the
-- writer has finished the inputs it had by then, or six hours on. Its body is
-- a snapshot (JSON), so it reads the same later.
CREATE TABLE IF NOT EXISTS digests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  client       TEXT NOT NULL REFERENCES clients(name),
  day          TEXT NOT NULL,         -- YYYY-MM-DD of its cut, where digest.at keeps time
  since        TEXT NOT NULL,         -- the window it covers: after the last cut
  until        TEXT NOT NULL,         -- up to its own
  body         TEXT NOT NULL,         -- JSON: the tasks, the drift, the docs proposals, the writer's open inputs
  written_at   TEXT NOT NULL,
  read_at      TEXT,                  -- the developer first read it
  last_read_at TEXT,
  reads        INTEGER NOT NULL DEFAULT 0,
  skipped_at   TEXT,                  -- or dismissed it unread
  UNIQUE (client, day)
);

-- Every cut Callboard settled, per workspace, with or without a digest: the
-- next window starts after the last one, so a quiet day loses nothing.
CREATE TABLE IF NOT EXISTS digest_cuts (
  client      TEXT NOT NULL REFERENCES clients(name),
  day         TEXT NOT NULL,
  cut_at      TEXT NOT NULL,
  settled_at  TEXT NOT NULL,
  digest_id   INTEGER REFERENCES digests(id),  -- NULL: nothing to report
  PRIMARY KEY (client, day)
);

-- Each task a digest listed: a task that merged one day and closed the next is listed once.
CREATE TABLE IF NOT EXISTS digest_tasks (
  task_id     TEXT PRIMARY KEY REFERENCES tasks(id),
  digest_id   INTEGER NOT NULL REFERENCES digests(id)
);

-- A recurring task (src/schedule.ts, callboard schedule): at each due time
-- the watcher queues a task in its initiative from the saved brief, with the
-- window the run covers filled in. Removing one keeps its row and its runs,
-- for the history; a name is taken only by a schedule not removed.
CREATE TABLE IF NOT EXISTS schedules (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  name          TEXT NOT NULL,
  title         TEXT NOT NULL,       -- each run's task title, before its due date
  brief         TEXT NOT NULL,       -- with {{since}}, {{until}}, and {{previous}}, filled for each run
  brief_changed_at TEXT,             -- when schedule edit last changed it; NULL: as added
  every         TEXT NOT NULL,       -- day | week
  on_day        INTEGER,             -- week: 0 (Sunday) to 6
  at_min        INTEGER NOT NULL,    -- the time of day, in minutes after midnight in tz
  tz            TEXT NOT NULL,
  template      TEXT NOT NULL,
  repo          TEXT NOT NULL,
  base          TEXT,                -- NULL: the repository's default branch when a run is queued
  branch_prefix TEXT NOT NULL,       -- a run's branch is this and its due date
  model         TEXT,                -- the model of the role that runs it (worker, or author); NULL: the template's
  pr_policy     TEXT NOT NULL,       -- review | auto-merge | auto-merge-unless-asked
  start         INTEGER NOT NULL DEFAULT 0, -- 1: a run's task is started once queued, as a delegate with ready would
  catch_up      TEXT NOT NULL DEFAULT 'latest', -- latest | all
  readers_json  TEXT NOT NULL DEFAULT '[]', -- a docs template's readers, given to each run
  since         TEXT NOT NULL,       -- the first run's {{since}}
  counts_from   TEXT NOT NULL,       -- only due times after this count: when added, or resumed, or made daily
  owed_json     TEXT NOT NULL DEFAULT '[]', -- due times ({ at, tz }) that had come when schedule edit changed the cadence, and no pass had acted on
  paused_at     TEXT,
  removed_at    TEXT,
  created_at    TEXT NOT NULL
);

-- Each due time of a schedule that Callboard acted on: a task queued for it,
-- a skip (the last run's task was still open), or an error (no task could
-- be queued). A queued run's outcome is its task's, settled when the task
-- closes; until then it is read from the task.
CREATE TABLE IF NOT EXISTS schedule_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER NOT NULL REFERENCES schedules(id),
  due_at      TEXT NOT NULL,
  tz          TEXT,                  -- the schedule's zone then, which its due date is read in; NULL: the schedule's now
  since       TEXT NOT NULL,         -- the window it covers, or would have
  until       TEXT NOT NULL,
  missed      INTEGER NOT NULL DEFAULT 0, -- earlier due times it covers too, missed while nothing ran (a skip: skipped with it)
  status      TEXT NOT NULL,         -- queued | skipped | error | succeeded | failed
  task_id     TEXT REFERENCES tasks(id),
  reason      TEXT,                  -- skipped: the open task; error: why; succeeded or failed: how its task ended
  merge_head  TEXT,                  -- the PR head Callboard last tried to merge
  merge_error TEXT,                  -- why that merge failed, until one succeeds
  merged_at   TEXT,                  -- when Callboard merged the run's PR
  bare_head   TEXT,                  -- a PR head no check had reported on, and since when: Callboard waits before it merges one
  bare_since  TEXT,
  previous    TEXT,                  -- queued: what {{previous}} was filled with ('' for no earlier success); NULL: queued before it was kept
  previous_report INTEGER REFERENCES reports(id), -- the report that text is from, whatever became of its task since
  at          TEXT NOT NULL,
  settled_at  TEXT,
  UNIQUE (schedule_id, due_at)
);

-- Timestamped observations and events: the short history per task.
CREATE TABLE IF NOT EXISTS events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,
  task_id        TEXT,
  participant_id TEXT,
  kind           TEXT NOT NULL,
  detail         TEXT NOT NULL DEFAULT ''
);

-- Raw harness hook events, ingested from the spool directory.
CREATE TABLE IF NOT EXISTS hook_events (
  spool_name     TEXT PRIMARY KEY,
  at             TEXT NOT NULL,
  launch_id      INTEGER,
  participant_id TEXT,
  harness        TEXT NOT NULL,
  event          TEXT NOT NULL,
  session_id     TEXT,
  payload        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS hook_events_launch ON hook_events (launch_id, at);

-- How far into each Codex thread of a launch Callboard has judged the input
-- messages: Codex's notify reports every user message of the thread at each
-- turn's end, so only those past this point are the turn's prompts. head is
-- the chain hash of the last judged message (judgeThread), never its text.
CREATE TABLE IF NOT EXISTS prompt_cursors (
  launch_id  INTEGER NOT NULL REFERENCES launches(id),
  session_id TEXT NOT NULL,
  judged     INTEGER NOT NULL,
  head       TEXT NOT NULL,
  PRIMARY KEY (launch_id, session_id)
);

-- What the watcher read from a launch's transcript (Claude, fake) or rollout
-- (Codex), for the agents view: the offset it reached, so the next read
-- starts there, and the latest reading (src/agents.ts Usage, as JSON): the
-- model, the effort, tokens in context, and Codex's rate limits. Never any
-- prompt or response text. A subagent's transcript has a row of its own.
-- The tokens used are kept per response, in usage_calls.
CREATE TABLE IF NOT EXISTS session_usage (
  launch_id INTEGER NOT NULL REFERENCES launches(id),
  path      TEXT NOT NULL,
  ino       INTEGER NOT NULL,
  offset    INTEGER NOT NULL,
  state     TEXT NOT NULL,
  read_at   TEXT NOT NULL,
  PRIMARY KEY (launch_id, path)
);

-- Each model response a launch's sessions made, for callboard usage: its
-- tokens by class (src/core/usage.ts), its model, and when. key is the
-- response's own ID (Claude: the message ID, else the request ID; Codex: the
-- rollout and which of its token counts it is), so a response written to several lines
-- or files counts once: each count is the largest any line gave, and the
-- response belongs to the file with its earliest line, a main session's on
-- a tie. main is 0 for a subagent's response: a line of its own transcript,
-- or a sidechain line in its session's. Never any text.
CREATE TABLE IF NOT EXISTS usage_calls (
  key            TEXT PRIMARY KEY,
  launch_id      INTEGER NOT NULL REFERENCES launches(id),
  path           TEXT NOT NULL,
  main           INTEGER NOT NULL,
  at             TEXT NOT NULL,
  model          TEXT NOT NULL,
  input          INTEGER NOT NULL DEFAULT 0,
  cache_read     INTEGER NOT NULL DEFAULT 0,
  cache_write    INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  output         INTEGER NOT NULL DEFAULT 0,
  reasoning      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS usage_calls_at ON usage_calls (at);
CREATE INDEX IF NOT EXISTS usage_calls_launch ON usage_calls (launch_id);

-- The models each workspace's sessions used, one row per workspace and
-- model however many calls, sessions, or profiles: what attention checks for
-- a price on every pass, in place of usage_calls. profile is one the model
-- was seen on, the first read, which need not be the first that used it.
-- Only harnesses whose provider publishes prices are here (PRICE_PAGES).
CREATE TABLE IF NOT EXISTS usage_models (
  client  TEXT NOT NULL,
  model   TEXT NOT NULL,
  profile TEXT NOT NULL,
  harness TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (client, model)
);

-- Models the developer said to leave with no price (callboard price
-- dismiss), in every workspace, as a price covers every workspace.
CREATE TABLE IF NOT EXISTS price_dismissals (
  model TEXT PRIMARY KEY,
  at    TEXT NOT NULL
);

-- A Claude Code subagent's transcript, read beside its session's: what
-- agent-*.meta.json names it (its type, and the description its session
-- gave it).
CREATE TABLE IF NOT EXISTS usage_subagents (
  path        TEXT PRIMARY KEY,
  launch_id   INTEGER NOT NULL REFERENCES launches(id),
  agent_type  TEXT,
  description TEXT
);

-- The CPU time of each background command an idle session waits on, as the
-- watcher last read it from /proc (src/background.ts), so a view can tell
-- a command that makes progress from one that has stopped: changed_at is
-- when its CPU time last moved (or when the watcher first saw it). A
-- command is named by its pid and its start time, so a reused pid is
-- another command. Rows go once the command ends or the session is no
-- longer idle.
CREATE TABLE IF NOT EXISTS background_cpu (
  participant_id TEXT NOT NULL,
  pid            INTEGER NOT NULL,
  started        INTEGER NOT NULL,
  cpu            INTEGER NOT NULL,
  changed_at     TEXT NOT NULL,
  PRIMARY KEY (participant_id, pid, started)
);

-- A launch whose session logs Callboard deleted, some days after its task
-- closed (src/sessionlogs.ts). Written before the first file goes, with the
-- files as verified; collected_at is set once every one is gone. A row with
-- collected_at NULL is an attempt that stopped part way: the next sweep
-- starts that launch over, and until then the usage reader reads what is
-- left of it.
CREATE TABLE IF NOT EXISTS session_logs (
  launch_id    INTEGER PRIMARY KEY REFERENCES launches(id),
  task_id      TEXT NOT NULL,
  started_at   TEXT NOT NULL,             -- the latest attempt began
  collected_at TEXT,                      -- every verified file is gone
  files        TEXT NOT NULL,             -- JSON [{path, role, dev, ino, size, mtime, ctime, deleted}]
  kept         TEXT NOT NULL DEFAULT '[]', -- JSON [{path, why}] named but left
  dirs         TEXT NOT NULL DEFAULT '[]', -- JSON [path] empty directories removed
  bytes        INTEGER NOT NULL           -- the deleted files' sizes, summed
);

-- Signals sent by agents (ask, submit, derive, done) that failed validation.
CREATE TABLE IF NOT EXISTS rejected_signals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  spool_name TEXT NOT NULL UNIQUE,
  reason     TEXT NOT NULL,
  payload    TEXT NOT NULL,
  dismissed  INTEGER NOT NULL DEFAULT 0,
  -- Whose it is, for the views, as far as the sender can be trusted (src/rejected.ts); NULL when not known.
  client         TEXT,
  task_id        TEXT,
  participant_id TEXT,
  told           TEXT,                    -- the reason as its workspace reads it, when reason names what another workspace holds
  handoff_id     INTEGER                  -- the handoff that tells the session that sent it
);
`;

export type DB = DatabaseSync;

/**
 * How long a connection waits for a lock another process holds before it
 * fails with "database is locked". Given when the connection opens, so its
 * first statement waits too: a connection that checkpoints at its close holds
 * the file's exclusive lock, and set by a pragma after journal_mode, the
 * wait would come too late for that pragma.
 */
const BUSY_TIMEOUT_MS = 5000;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
  // A database that cannot be set up (a home made read-only) is closed
  // here: a process that runs many commands (a test's) would otherwise keep
  // it open, and its WAL with it.
  try {
    setUp(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** Brings an open database to the current schema. Exported for the upgrade test, which runs it on databases in memory. */
export function setUp(db: DB): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  // The home's identity, made once: a path can name another home later (a symlink moved), and a lane sees another layout.
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(HOME_ID, randomUUID());
  addColumn(db, 'tasks', 'derived_from', 'TEXT');
  for (const col of ['closed_at', 'outcome', 'close_reason', 'close_started_at', 'close_progress_at', 'close_finished_at', 'template']) addColumn(db, 'tasks', col, 'TEXT');
  backfillTemplates(db);
  addColumn(db, 'tasks', 'idea', 'INTEGER REFERENCES ideas(id)');
  addColumn(db, 'tasks', 'held_at', 'TEXT');
  for (const col of ['park_requested_at', 'parked_at', 'parked_how', 'park_reason', 'park_by', 'resumed_at']) addColumn(db, 'tasks', col, 'TEXT');
  addColumn(db, 'tasks', 'name', "TEXT NOT NULL DEFAULT ''");
  for (const col of ['skills_off', 'plugins_off']) addColumn(db, 'tasks', col, "TEXT NOT NULL DEFAULT '[]'");
  addColumn(db, 'tasks', 'queue_place', 'INTEGER');
  addColumn(db, 'tasks', 'merge_place', 'INTEGER');
  addColumn(db, 'tasks', 'merge_place_by', 'TEXT');
  addColumn(db, 'participants', 'worktree_created', 'INTEGER');
  for (const col of ['typed_at', 'typed_hook', 'released_at', 'dev_released_at', 'hold_since', 'background_live_at']) addColumn(db, 'participants', col, 'TEXT');
  addColumn(db, 'typing_claims', 'released_at', 'TEXT');
  addColumn(db, 'acks', 'via', 'TEXT');
  // NULL is a plain question; pr-body carries a document.
  addColumn(db, 'questions', 'kind', 'TEXT');
  // The commit a pr-body question's body was asked for: the task's converged commit when it was asked. NULL before it was recorded.
  addColumn(db, 'questions', 'commit_sha', 'TEXT');
  // The commit its text was written for. NULL before it was recorded: commit_sha is all there is to go by.
  addColumn(db, 'questions', 'text_commit', 'TEXT');
  // The PR's body as the watcher last read it, and the approved question whose body Callboard last set on it.
  addColumn(db, 'prs', 'body', 'TEXT');
  addColumn(db, 'prs', 'body_question', 'INTEGER');
  // The PR's head as gh last reported it: Callboard pushes later commits only when that is the task's branch in origin's repository.
  addColumn(db, 'prs', 'head_repo', 'TEXT');
  addColumn(db, 'prs', 'head_ref', 'TEXT');
  // The branch the PR merges into, and the checks on its head that ended neither failing nor succeeding: a merge Callboard makes itself checks both.
  addColumn(db, 'prs', 'base_ref', 'TEXT');
  addColumn(db, 'prs', 'unsettled_json', 'TEXT');
  // Whether a check that is no job of the CI check still runs on head_oid: what CI says stands apart (src/mergeline.ts).
  addColumn(db, 'prs', 'others_pending', 'INTEGER');
  // The head's GitHub Actions jobs, with what each CI check job's notice says it checked: the Check line's CI part.
  addColumn(db, 'prs', 'ci_json', 'TEXT');
  // The last run of the CI check that passed in full on any head of the PR ({head, base, run}): a push replaces ci_json, and a later commit that changes only the journal can rest on it.
  addColumn(db, 'prs', 'ci_passed_json', 'TEXT');
  // A pr-body question's PR title, and the document version the developer approved (NULL until approved).
  addColumn(db, 'questions', 'title', 'TEXT');
  // The converged review round a no-pr decision was asked for: a later round (even at the same commit) gets a decision of its own.
  addColumn(db, 'questions', 'round', 'INTEGER');
  // What a question rests on, given apart from it; NULL for one asked before, whose text may hold both.
  addColumn(db, 'questions', 'context', 'TEXT');
  if (!(db.prepare('PRAGMA table_info(questions)').all() as { name: string }[]).some((c) => c.name === 'approved_doc')) {
    addColumn(db, 'questions', 'approved_doc', 'INTEGER');
    backfillApprovals(db);
  }
  relaxQuestions(db);
  addColumn(db, 'submissions', 'warning', 'TEXT');
  addColumn(db, 'submissions', 'rebase_of', 'TEXT');
  addColumn(db, 'submissions', 'plan', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'submissions', 'carry', 'TEXT');
  addColumn(db, 'submissions', 'carry_round', 'INTEGER');
  addColumn(db, 'submissions', 'carry_from', 'TEXT');
  addColumn(db, 'submissions', 'carry_note', 'TEXT');
  addColumn(db, 'launches', 'prefs', 'TEXT');
  addColumn(db, 'launches', 'temp_dir', 'TEXT');
  addColumn(db, 'launches', 'launcher', 'TEXT');
  for (const t of ['launches', 'launch_waits']) for (const col of ['requested_by', 'requested_agent']) addColumn(db, t, col, 'TEXT');
  addColumn(db, 'launch_waits', 'short_since', 'TEXT');
  addColumn(db, 'launch_waits', 'not_before', 'TEXT');
  addColumn(db, 'launch_waits', 'failures', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'launches', 'start_failures', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'launches', 'place', 'TEXT');
  addColumn(db, 'handoffs', 'prefs', 'TEXT');
  // Workspaces from before they had colors get one each, the oldest first.
  addColumn(db, 'clients', 'color', 'TEXT');
  assignColors(db);
  addColumn(db, 'handoffs', 'launch_id', 'INTEGER');
  addColumn(db, 'handoffs', 'received_at', 'TEXT');
  addColumn(db, 'handoffs', 'receipt', 'TEXT');
  addColumn(db, 'docs_checks', 'identity', 'TEXT');
  addColumn(db, 'docs_checks', 'problems', 'TEXT');
  // Reports from before outcomes existed are done.
  addColumn(db, 'reports', 'outcome', "TEXT NOT NULL DEFAULT 'done'");
  addColumn(db, 'predictions', 'delivery', 'INTEGER');
  backfillPredictionDelivery(db);
  relaxAdvisorQuestions(db);
  // A home that ran the writer's branch before it merged may have its inputs without these.
  for (const col of ['reopens', 'cancelled']) addColumn(db, 'writer_inputs', col, 'INTEGER NOT NULL DEFAULT 0');
  for (const col of ['item', 'briefing_id']) addColumn(db, 'advisor_memory_log', col, col === 'item' ? 'TEXT' : 'INTEGER');
  addColumn(db, 'advisor_notes', 'source', "TEXT NOT NULL DEFAULT 'advisor'");
  // A session with its notes only, from before standby: standby now.
  db.exec("UPDATE advisor_sessions SET item = 'standby' WHERE item = 'none'");
  for (const col of ['depth', 'docs_note', 'docs_none', 'docs_dropped', 'last_read_at']) addColumn(db, 'briefings', col, 'TEXT');
  // Who acknowledged a convergence: a delegate's ack is not the developer looking. Earlier ones are read from the event log.
  if (!(db.prepare('PRAGMA table_info(acks)').all() as { name: string }[]).some((c) => c.name === 'by_agent')) {
    addColumn(db, 'acks', 'by_agent', 'TEXT');
    db.exec(`UPDATE acks SET by_agent = (SELECT substr(e.detail, 1, instr(e.detail, ' under delegation acknowledged') - 1) FROM events e
      WHERE e.task_id = acks.task_id AND e.kind = 'ack' AND e.detail LIKE '% under delegation acknowledged convergence at round ' || acks.round || ' (%'
      ORDER BY e.id DESC LIMIT 1) WHERE via = 'ack'`);
  }
  addColumn(db, 'briefings', 'docs_idea', 'INTEGER');
  // Briefings posted on the PR: one written before was written for the developer alone, and keeps a NULL audience, so it is never posted.
  for (const col of ['audience', 'posted_at', 'posted_url', 'post_error', 'post_retry_at']) addColumn(db, 'briefings', col, 'TEXT');
  addColumn(db, 'briefings', 'post_attempts', 'INTEGER NOT NULL DEFAULT 0');
  // The briefing in brief and what it left for the developer, taken when it is written, kept past the close for the digest.
  for (const col of ['brief', 'flagged']) addColumn(db, 'briefings', col, 'TEXT');
  digestInputs(db);
  repoPrefs(db);
  // Whose a refused signal is, and the handoff that tells its sender. Earlier rows stay the full view's alone.
  for (const col of ['client', 'task_id', 'participant_id', 'told']) addColumn(db, 'rejected_signals', col, 'TEXT');
  addColumn(db, 'rejected_signals', 'handoff_id', 'INTEGER');
  // The PR's base as polled, for status's Check line (src/check.ts).
  addColumn(db, 'prs', 'base_oid', 'TEXT');
  // Why a conflicting PR's repository keeps its base's history linear, so its author rebases instead of merging the base in.
  addColumn(db, 'prs', 'linear_history', 'TEXT');
  // When the poll now under way began (NULL between polls): GitHub may answer it passes later, and its data is as old as this.
  addColumn(db, 'prs', 'poll_started_at', 'TEXT');
  // What a failed open or edit read on GitHub before it wrote: a retry compares with it.
  addColumn(db, 'publishes', 'before_json', 'TEXT');
  // Where a push went, and whether git confirmed that it moved the branch: an earlier row does not say, and gives no right to replace a commit.
  for (const col of ['repo', 'ref', 'over_sha']) addColumn(db, 'publishes', col, 'TEXT');
  addColumn(db, 'publishes', 'confirmed', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'ci_runs', 'after_head', 'TEXT');
  // A match that an earlier version saw is not known: the run then releases nothing, as before.
  addColumn(db, 'ci_runs', 'matched_tip', 'TEXT');
  // schedule edit: when the brief changed, and what the old times owed; and what each run was told of the run before it.
  addColumn(db, 'schedules', 'brief_changed_at', 'TEXT');
  addColumn(db, 'schedules', 'owed_json', "TEXT NOT NULL DEFAULT '[]'");
  // The zone each run came due in: for earlier ones their schedule's, which nothing could change before this was kept.
  addColumn(db, 'schedule_runs', 'tz', 'TEXT', 'UPDATE schedule_runs SET tz = (SELECT tz FROM schedules WHERE id = schedule_id)');
  addColumn(db, 'schedule_runs', 'previous', 'TEXT');
  addColumn(db, 'schedule_runs', 'previous_report', 'INTEGER REFERENCES reports(id)');
  // Whether the PR is a draft on GitHub, and its title there, as last polled.
  addColumn(db, 'prs', 'draft', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'prs', 'title', 'TEXT');
  // Whether pr.draft-at-convergence was on for the task when Callboard first saw the round; NULL, as for every earlier round, is no.
  addColumn(db, 'rounds', 'draft_ok', 'INTEGER');
  // Whether the approval asked for the PR to be ready (1) or a draft (0), or left it as it is (NULL), and when that was asked.
  addColumn(db, 'questions', 'pr_ready', 'INTEGER');
  addColumn(db, 'questions', 'pr_ready_at', 'TEXT');
  addColumn(db, 'advisor_checks', 'pr_ready', 'INTEGER');
  // What a briefing says, kept past the close: whether it disagrees, whether it gives a bigger picture, and its words (NULL: written while
  // it had other sections); and developer when the developer asked for it (NULL: Callboard started it at the convergence).
  for (const col of ['disagrees', 'bigger', 'words']) addColumn(db, 'briefings', col, 'INTEGER');
  addColumn(db, 'briefings', 'asked_by', 'TEXT');
  // edit: the developer's edited body, before its approval goes; look: the author's text, which holds nothing. read_at: when the developer read a look's findings.
  addColumn(db, 'advisor_checks', 'purpose', "TEXT NOT NULL DEFAULT 'edit'");
  addColumn(db, 'advisor_checks', 'read_at', 'TEXT');
  // The briefing the developer's approval named, which goes on the PR; for an edited body, kept with its check until the approval goes.
  addColumn(db, 'advisor_checks', 'briefing_id', 'INTEGER');
  addColumn(db, 'questions', 'briefing_id', 'INTEGER');
  // Where a PR text's question stands with the advisor (src/points.ts): advisor, author, or check while it waits for one, else how that wait ended;
  // since when it waits, when the batch of points closed, and the briefing's comment its approval offers. NULL: asked before questions waited.
  for (const col of ['advice', 'advice_from', 'advice_closed', 'offer_text']) addColumn(db, 'questions', col, 'TEXT');
  addColumn(db, 'questions', 'offer_briefing', 'INTEGER');
  addColumn(db, 'briefings', 'why', 'TEXT');
  addColumn(db, 'briefings', 'sampled', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'advisor_checks', 'second', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'advisor_points', 'late', 'INTEGER NOT NULL DEFAULT 0');
  // Approvals from before they named a briefing keep the rule they were made under (keptHere in src/publishing/briefingpost.ts).
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('approvals_name_briefings_since', ?)").run(now());
  // A briefing has one length now: what was set for its depth says nothing.
  db.exec("DELETE FROM prefs WHERE key = 'briefing.depth'");
  // A delegate's status may hold its items until a time (note --until).
  addColumn(db, 'delegate_notes', 'good_until', 'TEXT');
  addColumn(db, 'writer_inputs', 'start_failures', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'writer_inputs', 'retry_at', 'TEXT');
  // Which commits a check for private names read: one from before is made again (checkCommit in src/privacy.ts).
  addColumn(db, 'private_checks', 'read_from', 'TEXT');
  // An approval is for the commit the developer saw: the one an edited text's check began with; the note given with an approval; the version
  // approved, once a newer revision came before that took effect; and the question that approval was of, on the one that asks again.
  addColumn(db, 'advisor_checks', 'commit_sha', 'TEXT');
  addColumn(db, 'questions', 'approval_note', 'TEXT');
  addColumn(db, 'questions', 'lapsed_doc', 'INTEGER');
  addColumn(db, 'questions', 'again_for', 'INTEGER');
  // Briefings read before reads were counted were read once.
  if (!(db.prepare('PRAGMA table_info(briefings)').all() as { name: string }[]).some((c) => c.name === 'reads')) {
    addColumn(db, 'briefings', 'reads', 'INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE briefings SET reads = 1 WHERE read_at IS NOT NULL');
  }
  // The [done] attention kind is now [converged]: carry pushed keys over so
  // nothing already pushed is pushed again under its new key.
  db.exec("UPDATE OR IGNORE notified SET key = 'converged:' || substr(key, 6), kind = 'converged' WHERE key LIKE 'done:%'");
  db.exec("DELETE FROM notified WHERE key LIKE 'done:%'");
  renameTextOnly(db);
  // Convergences seen before Callboard prompted authors after them were followed up by hand.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('followups_since', ?)").run(now());
  // Bodies approved before Callboard published them were pushed and opened by their authors: Callboard opens no PR for them.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('publishes_since', ?)").run(now());
  // A PR whose body was approved before Callboard posted briefings was approved without being told: it gets no briefing comment.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('briefings_posted_since', ?)").run(now());
  // The first digest window starts here.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('digests_since', ?)").run(now());
  // Handoffs sent before Callboard recorded receipts are not checked for one.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('receipts_since', ?)").run(now());
}

/**
 * Preferences from before a repository's belonged to one workspace and
 * followed its address: they were stored under its folder's path, for every
 * workspace. SQLite cannot change a primary key in place, so the table is
 * rebuilt, once, in one write transaction that another process may have run
 * first. Each repository row is copied to every workspace that works in the
 * folder (to every workspace, when none does), so it keeps its effect. It
 * goes under the address Callboard last recorded for the folder's tasks, where
 * that is on GitHub, since the folder may have moved already; else under the
 * path, until the folder's address is first seen. Where two folders of one
 * address set a key, a value that allows nothing goes before one that does,
 * and then the later. The old row stays for a watcher of the earlier version
 * that still runs: without it, a repository's off would stop holding there.
 */
function repoPrefs(db: DB): void {
  const old = () => !(db.prepare('PRAGMA table_info(prefs)').all() as { name: string }[]).some((c) => c.name === 'client');
  if (!old()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (old()) {
      db.exec('ALTER TABLE prefs RENAME TO prefs_old');
      db.exec(SCHEMA);
      db.exec('INSERT INTO prefs (layer, scope, key, value, set_at) SELECT layer, scope, key, value, set_at FROM prefs_old');
      db.exec('DROP TABLE prefs_old');
      const everyone = (db.prepare('SELECT name FROM clients').all() as { name: string }[]).map((c) => c.name);
      const users = db.prepare(`SELECT i.client AS name FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.repo = ?1
        UNION SELECT i.client FROM repos r JOIN initiatives i ON i.id = r.initiative_id WHERE r.path = ?1`);
      // The latest check of any origin: one before it says nothing of what the folder is now. On another host its text has lost the port and case, so it names nothing here.
      const address = db.prepare("SELECT p.remote FROM private_checks p JOIN tasks t ON t.id = p.task_id WHERE t.repo = ? ORDER BY p.checked_at DESC LIMIT 1");
      const copy = db.prepare("INSERT OR IGNORE INTO prefs (layer, client, scope, key, value, set_at) VALUES ('repo', ?, ?, ?, ?, ?)");
      const folder = db.prepare('INSERT OR IGNORE INTO repo_folders (client, path, address) VALUES (?, ?, ?)');
      const rows = db.prepare("SELECT scope, key, value, set_at FROM prefs WHERE layer = 'repo' AND client = '' ORDER BY set_at DESC").all() as { scope: string; key: string; value: string; set_at: string }[];
      for (const r of [...rows.filter((x) => WITHHELD[x.key] === x.value), ...rows]) {
        const remote = (address.get(r.scope) as { remote: string | null } | undefined)?.remote ?? null;
        const at = remote?.startsWith('github.com/') ? remote : null;
        const own = (users.all(r.scope) as { name: string }[]).map((c) => c.name);
        for (const c of own.length ? own : everyone) {
          copy.run(c, at ?? r.scope, r.key, r.value, r.set_at);
          if (at) folder.run(c, r.scope, at);
        }
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * What the digest last reported of each writer input: an input is reported
 * again when its range (to_rev) or status changes. Made here, not in the
 * schema, so that the inputs that exist when it is made are taken as
 * reported already: drift from before the digest is never reported, and an
 * input still waiting then is reported once it grows or is decided.
 */
function digestInputs(db: DB): void {
  if ((db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'digest_inputs'").all()).length) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS digest_inputs (
      input_id    INTEGER PRIMARY KEY REFERENCES writer_inputs(id),
      to_rev      TEXT,                  -- as last reported
      status      TEXT NOT NULL,
      digest_id   INTEGER REFERENCES digests(id)  -- the digest that reported it; NULL: there before the digest was
    )`);
    db.exec('INSERT OR IGNORE INTO digest_inputs (input_id, to_rev, status) SELECT id, to_rev, status FROM writer_inputs');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * PR-body questions answered before approvals were recorded: the answers
 * that approved (approvedBefore: "open it" alone, or the exact text the
 * dialog wrote, which names the developer's saved version when it approved
 * one) record the version approved. A recorded PR carries the latest
 * approved body.
 */
function backfillApprovals(db: DB): void {
  const answered = db.prepare("SELECT id, answer FROM questions WHERE kind = 'pr-body' AND status = 'answered' AND answer IS NOT NULL").all() as { id: number; answer: string }[];
  const versions = db.prepare('SELECT id, version, by, path FROM documents WHERE question_id = ? ORDER BY version');
  const set = db.prepare('UPDATE questions SET approved_doc = ? WHERE id = ?');
  for (const r of answered) {
    const docs = versions.all(r.id) as { id: number; version: number; by: string; path: string }[];
    const asked = docs.find((d) => d.version === 1);
    if (!asked) continue;
    const id = approvedBefore(r.answer, docs.filter((d) => d.by === 'developer'), asked.id);
    if (id !== undefined) set.run(id, r.id);
  }
  db.exec(`UPDATE prs SET body_question = (SELECT MAX(id) FROM questions x WHERE x.task_id = prs.task_id AND x.approved_doc IS NOT NULL) WHERE body_question IS NULL`);
}

/**
 * The docs check once called text-only is now behavior-change: its stored
 * checks and decisions, the attention keys already pushed or taken back, and
 * the triggers of handoffs it caused carry the new name, so nothing is
 * checked, pushed, or sent again under it. Where a row under the new name
 * exists already (another process renamed it first), the old row is dropped.
 */
function renameTextOnly(db: DB): void {
  for (const t of ['docs_checks', 'docs_decisions']) {
    db.exec(`UPDATE OR IGNORE ${t} SET kind = 'behavior-change' WHERE kind = 'text-only'`);
    db.exec(`DELETE FROM ${t} WHERE kind = 'text-only'`);
  }
  db.exec("UPDATE OR IGNORE notified SET key = 'behavior-change:' || substr(key, 11), kind = 'behavior-change' WHERE key LIKE 'text-only:%'");
  db.exec("DELETE FROM notified WHERE key LIKE 'text-only:%'");
  db.exec("UPDATE take_backs SET item_key = 'behavior-change:' || substr(item_key, 11) WHERE item_key LIKE 'text-only:%'");
  // A handoff row may be referenced elsewhere: one left by a conflict stays, under a trigger nothing makes any more.
  for (const t of ['handoffs', 'relays']) {
    db.exec(`UPDATE OR IGNORE ${t} SET trigger_key = replace(trigger_key, 'text-only:', 'behavior-change:') WHERE trigger_key LIKE 'docs-return:%text-only:%'`);
  }
}

/**
 * Tasks planned before the template was stored: the name comes from the
 * latest plan event, which has always named it. A task never planned (its
 * sessions assigned, or none yet) keeps none.
 */
function backfillTemplates(db: DB): void {
  const todo = db.prepare(`SELECT t.id, (SELECT detail FROM events e WHERE e.task_id = t.id AND e.kind = 'plan' ORDER BY e.id DESC LIMIT 1) AS detail
    FROM tasks t WHERE t.template IS NULL`).all() as { id: string; detail: string | null }[];
  for (const r of todo) {
    const name = r.detail ? / from template (\S+) \(/.exec(r.detail)?.[1] : undefined;
    if (name) db.prepare('UPDATE tasks SET template = ? WHERE id = ? AND template IS NULL').run(name, r.id);
  }
}

/**
 * Predictions recorded before their delivery state was stored: the state
 * comes from the latest delivery event for the task's initiative at or
 * before the prediction. Every delivery on|off has logged one since the
 * first version, and an initiative starts with delivery off, so no event
 * before the prediction means it was off.
 */
function backfillPredictionDelivery(db: DB): void {
  db.exec(`UPDATE predictions SET delivery = COALESCE((
      SELECT CASE WHEN e.detail = 'delivery turned on for ' || t.initiative_id THEN 1 ELSE 0 END
      FROM events e JOIN tasks t ON t.id = predictions.task_id
      WHERE e.kind = 'delivery' AND e.at <= predictions.at
        AND e.detail IN ('delivery turned on for ' || t.initiative_id, 'delivery turned off for ' || t.initiative_id)
      ORDER BY e.at DESC, e.id DESC LIMIT 1), 0)
    WHERE delivery IS NULL`);
}

/**
 * advisor_questions from before the advisor answered the developer's
 * questions required a briefing and a section; a question for a consult or
 * a check has neither. SQLite cannot drop NOT NULL in place, so the table is
 * rebuilt, once, in one write transaction that another process may have run
 * first.
 */
function relaxAdvisorQuestions(db: DB): void {
  const strict = () => (db.prepare('PRAGMA table_info(advisor_questions)').all() as { name: string; notnull: number }[])
    .some((c) => c.name === 'briefing_id' && c.notnull === 1);
  if (!strict()) return;
  // As SQLite's recipe for changing a table's definition: constraints off around the copy (it cannot change inside a transaction).
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (strict()) {
      db.exec(`CREATE TABLE advisor_questions_new (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        briefing_id INTEGER REFERENCES briefings(id),
        task_id     TEXT NOT NULL REFERENCES tasks(id),
        section     TEXT,
        text        TEXT NOT NULL,
        asked_by    TEXT NOT NULL,
        asked_at    TEXT NOT NULL,
        answer      TEXT,
        answered_by TEXT,
        answered_at TEXT,
        consult_id  INTEGER,
        check_id    INTEGER
      );
      INSERT INTO advisor_questions_new (id, briefing_id, task_id, section, text, asked_by, asked_at, answer, answered_by, answered_at)
        SELECT id, briefing_id, task_id, section, text, asked_by, asked_at, answer, answered_by, answered_at FROM advisor_questions;
      DROP TABLE advisor_questions;
      ALTER TABLE advisor_questions_new RENAME TO advisor_questions;`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * questions from before a delegate could ask without a task required one,
 * and had no workspace of its own. SQLite cannot drop NOT NULL in place, so
 * the table is rebuilt to questionsTable, once, keeping every id and the
 * next one, in one write transaction that another process may have run
 * first. Runs after the addColumn calls for questions, so every column it
 * copies is there.
 */
function relaxQuestions(db: DB): void {
  const strict = () => (db.prepare('PRAGMA table_info(questions)').all() as { name: string; notnull: number }[])
    .some((c) => c.name === 'task_id' && c.notnull === 1);
  if (!strict()) return;
  const cols = 'id, task_id, raised_by, text, status, answer, answered_via, created_at, answered_at, kind, commit_sha, text_commit, title, round, context, approved_doc';
  // As SQLite's recipe for changing a table's definition: constraints off around the copy (it cannot change inside a transaction).
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (strict()) {
      const seq = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'questions'").get() as { seq: number } | undefined)?.seq ?? 0;
      db.exec(`${questionsTable('questions_new')}
        INSERT INTO questions_new (${cols}) SELECT ${cols} FROM questions;
        DROP TABLE questions;
        ALTER TABLE questions_new RENAME TO questions;`);
      // A question deleted at the top keeps its id used: the next one is past it, as before.
      db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'questions'").run(seq);
      if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'questions'").get() && seq) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('questions', ?)").run(seq);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Brings a database created by an earlier version up to the current schema.
 * Several processes can open the database at once (the watcher and a CLI
 * command right after an upgrade), so the check and the ALTER run in one
 * write transaction, and a column another process added first is accepted.
 * fill sets what the rows there already hold in it, in that transaction: the
 * column is never there unfilled, and is filled once.
 */
export function addColumn(db: DB, table: string, column: string, decl: string, fill?: string): void {
  const has = () => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  if (has()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!has()) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
      if (fill) db.exec(fill);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    if (!/duplicate column name/i.test(String((e as Error).message))) throw e;
  }
}

const HOME_ID = 'home-id';

/**
 * This Callboard home's identity: made once, when its database is first
 * opened to write, and kept with it. Every session Callboard launches
 * carries it (CALLBOARD_HOME_ID), so what a session's run records names
 * its home by what the home is, never by a path to it. Null only in a
 * database no version that makes it has opened to write.
 */
export function homeId(db: DB): string | null {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(HOME_ID) as { value: string } | undefined)?.value ?? null;
}

/**
 * Opens the database to read only, with no schema change: for a command a
 * sandboxed agent runs (private-check), which may not write to Callboard's
 * home. SQLite reads a WAL database that way while its -shm file exists. When
 * neither -wal nor -shm exists, everything is in the main file and no writer
 * is open, so it is opened immutable, which needs no shared memory. An
 * immutable connection takes no lock, so only a failure to create those files
 * leads to it, never a lock another process holds: the last connection to
 * close deletes the -wal file before it lets go of its lock.
 */
export function openDbReadOnly(path: string): DB {
  if (!existsSync(path)) throw new Error(`no Callboard database at ${path}`);
  try {
    const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    try {
      db.prepare('SELECT 1 FROM settings LIMIT 1').get();
    } catch (e) {
      db.close();
      throw e;
    }
    return db;
  } catch (e) {
    if (!cannotCreateFiles(e) || existsSync(`${path}-wal`)) throw e;
    const uri = `file:${path.replace(/%/g, '%25').replace(/\?/g, '%3F').replace(/#/g, '%23')}?immutable=1`;
    return new DatabaseSync(uri, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  }
}

/** Whether SQLite failed because it may not write where the database is: SQLITE_READONLY or SQLITE_CANTOPEN, the low byte of its extended codes. */
function cannotCreateFiles(e: unknown): boolean {
  const code = Number((e as { errcode?: number }).errcode) & 0xff;
  return code === 8 || code === 14;
}

/** The time now as Callboard records it: on its clock (src/clock.ts). */
export function now(): string {
  return nowIso();
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getSetting(db: DB, key: string, fallback: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? fallback;
}

export function setSetting(db: DB, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function logEvent(
  db: DB,
  kind: string,
  detail: string,
  ids: { task?: string | null; participant?: string | null } = {},
): void {
  db.prepare(
    'INSERT INTO events (at, task_id, participant_id, kind, detail) VALUES (?, ?, ?, ?, ?)',
  ).run(now(), ids.task ?? null, ids.participant ?? null, kind, detail);
}
