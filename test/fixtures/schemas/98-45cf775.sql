-- The schema openDb created for a new database at the commit that added this file.
-- Written by generate.ts from src/db.ts; do not edit.

CREATE TABLE acks (
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  round      INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  at         TEXT NOT NULL,
  via        TEXT,                -- ack | close; NULL before Callboard recorded it
  by_agent   TEXT,                -- the delegate that acknowledged it; NULL for the developer
  PRIMARY KEY (task_id, round)
);

CREATE TABLE advisor_change_proposals (
  change_id   INTEGER NOT NULL REFERENCES advisor_memory_log(id),
  proposal_id INTEGER NOT NULL REFERENCES advisor_proposals(id),
  PRIMARY KEY (change_id, proposal_id)
);

CREATE TABLE advisor_checks (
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
, pr_ready INTEGER, commit_sha TEXT);

CREATE TABLE advisor_consults (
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

CREATE TABLE advisor_memory_log (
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

CREATE TABLE advisor_memory_signals (
  spool_name TEXT PRIMARY KEY,
  at         TEXT NOT NULL
);

CREATE TABLE advisor_notes (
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

CREATE TABLE advisor_points (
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

CREATE TABLE advisor_proposals (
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

CREATE TABLE advisor_questions (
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

CREATE TABLE advisor_sessions (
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

CREATE TABLE background_cpu (
  participant_id TEXT NOT NULL,
  pid            INTEGER NOT NULL,
  started        INTEGER NOT NULL,
  cpu            INTEGER NOT NULL,
  changed_at     TEXT NOT NULL,
  PRIMARY KEY (participant_id, pid, started)
);

CREATE TABLE base_commits (
  repo         TEXT NOT NULL,     -- owner/name on GitHub, lowercased
  commit_sha   TEXT NOT NULL,
  parents_json TEXT,              -- its parents' ids; NULL: not read
  tree         TEXT,
  tries        INTEGER NOT NULL DEFAULT 0,  -- reads that failed
  due_at       TEXT,              -- no read before this
  PRIMARY KEY (repo, commit_sha)
);

CREATE TABLE briefings (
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

CREATE TABLE ci_runs (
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

CREATE TABLE cleanup_findings (
  key      TEXT PRIMARY KEY,
  kind     TEXT NOT NULL,           -- session | temp | tests
  subject  TEXT NOT NULL,           -- session name or path
  size     INTEGER,                 -- bytes: resident memory of a session, disk use of a path
  detail   TEXT NOT NULL,
  client   TEXT,                    -- the workspace it belongs to, when Callboard knows; NULL otherwise
  found_at TEXT NOT NULL             -- first found; kept by every sweep that still finds it
);

CREATE TABLE clients (
  name           TEXT PRIMARY KEY,
  claude_profile TEXT,
  codex_profile  TEXT,
  fake_profile   TEXT,
  color          TEXT              -- the console's color picked for it, kept (src/colors.ts); workspace.color goes before it
);

CREATE TABLE delegate_handoffs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  agent       TEXT NOT NULL,
  at          TEXT NOT NULL,
  seen        TEXT NOT NULL
);

CREATE TABLE delegate_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  agent      TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         TEXT NOT NULL,
  good_until TEXT
);

CREATE TABLE delegations (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  agent  TEXT NOT NULL,
  kind   TEXT NOT NULL,              -- converged | ready | own-holds | cleanup | park | tests | messages
  layer  TEXT NOT NULL,              -- client (a workspace) | initiative | repo
  scope  TEXT NOT NULL,              -- the workspace, initiative id, or repository root
  client TEXT NOT NULL,              -- the workspace whose work it covers
  set_at TEXT NOT NULL,
  UNIQUE (agent, kind, layer, scope, client)
);

CREATE TABLE derivations (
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

CREATE TABLE digest_cuts (
  client      TEXT NOT NULL REFERENCES clients(name),
  day         TEXT NOT NULL,
  cut_at      TEXT NOT NULL,
  settled_at  TEXT NOT NULL,
  digest_id   INTEGER REFERENCES digests(id),  -- NULL: nothing to report
  PRIMARY KEY (client, day)
);

CREATE TABLE digest_inputs (
      input_id    INTEGER PRIMARY KEY REFERENCES writer_inputs(id),
      to_rev      TEXT,                  -- as last reported
      status      TEXT NOT NULL,
      digest_id   INTEGER REFERENCES digests(id)  -- the digest that reported it; NULL: there before the digest was
    );

CREATE TABLE digest_tasks (
  task_id     TEXT PRIMARY KEY REFERENCES tasks(id),
  digest_id   INTEGER NOT NULL REFERENCES digests(id)
);

CREATE TABLE digests (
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

CREATE TABLE docs_checked (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  repo    TEXT NOT NULL,
  rev     TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round, repo)
);

CREATE TABLE docs_checks (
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

CREATE TABLE docs_converged (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round)
);

CREATE TABLE docs_decisions (
  task_id  TEXT NOT NULL REFERENCES tasks(id),
  kind     TEXT NOT NULL,
  subject  TEXT NOT NULL,
  decision TEXT NOT NULL,            -- accept | return
  note     TEXT,
  at       TEXT NOT NULL,
  PRIMARY KEY (task_id, kind, subject)
);

CREATE TABLE docs_reads (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round   INTEGER NOT NULL,
  helped  TEXT NOT NULL,             -- yes | partly | no
  note    TEXT,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, round)
);

CREATE TABLE documents (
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

CREATE TABLE draft_prs (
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

CREATE TABLE events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,
  task_id        TEXT,
  participant_id TEXT,
  kind           TEXT NOT NULL,
  detail         TEXT NOT NULL DEFAULT ''
);

CREATE TABLE former_workspaces (
  name       TEXT PRIMARY KEY,
  client     TEXT NOT NULL REFERENCES clients(name),   -- the workspace as it is called now
  renamed_at TEXT NOT NULL
);

CREATE TABLE github_calls (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL UNIQUE,
  task_id    TEXT,
  step       TEXT,               -- a write: push | draft | open | body | ready | retarget | comment | merge | dispatch | cancel; NULL: a read
  what       TEXT NOT NULL,      -- in words, for whoever asks what a pass waits on
  ctx_json   TEXT,               -- a write: what it was for
  started_at TEXT NOT NULL
);

CREATE TABLE handoff_notes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER,            -- the session that wrote it
  text           TEXT NOT NULL,
  at             TEXT NOT NULL,
  given_launch   INTEGER             -- the session its resume briefing went to
);

CREATE TABLE handoffs (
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

CREATE TABLE hook_events (
  spool_name     TEXT PRIMARY KEY,
  at             TEXT NOT NULL,
  launch_id      INTEGER,
  participant_id TEXT,
  harness        TEXT NOT NULL,
  event          TEXT NOT NULL,
  session_id     TEXT,
  payload        TEXT NOT NULL
);

CREATE TABLE idea_answers (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id  INTEGER NOT NULL REFERENCES ideas(id),
  at       TEXT NOT NULL,
  question TEXT,                   -- the blocker's text when it was answered
  answer   TEXT NOT NULL
);

CREATE TABLE idea_labels (
  idea_id INTEGER NOT NULL REFERENCES ideas(id),
  label   TEXT NOT NULL,
  PRIMARY KEY (idea_id, label)
);

CREATE TABLE ideas (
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

CREATE TABLE initiatives (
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

CREATE TABLE launch_waits (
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

CREATE TABLE launches (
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

CREATE TABLE messages (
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

CREATE TABLE notified (
  key     TEXT PRIMARY KEY,
  kind    TEXT NOT NULL,
  task_id TEXT,
  at      TEXT NOT NULL,
  how     TEXT NOT NULL              -- pushed | seeded
);

CREATE TABLE overview_readings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT, -- V<n>
  overview_id  INTEGER NOT NULL REFERENCES overviews(id),
  version      INTEGER NOT NULL,      -- the version it was given, 0 for none
  participant  TEXT NOT NULL,
  links        TEXT NOT NULL,
  members      TEXT NOT NULL,         -- JSON: id, brief, plan, change, and whether the index showed it whole
  at           TEXT NOT NULL
);

CREATE TABLE overview_tasks (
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

CREATE TABLE overview_versions (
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

CREATE TABLE overviews (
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

CREATE TABLE participants (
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

CREATE TABLE predictions (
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

CREATE TABLE prefs (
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

CREATE TABLE price_dismissals (
  model TEXT PRIMARY KEY,
  at    TEXT NOT NULL
);

CREATE TABLE private_checks (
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

CREATE TABLE prompt_cursors (
  launch_id  INTEGER NOT NULL REFERENCES launches(id),
  session_id TEXT NOT NULL,
  judged     INTEGER NOT NULL,
  head       TEXT NOT NULL,
  PRIMARY KEY (launch_id, session_id)
);

CREATE TABLE prs (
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
, body TEXT, body_question INTEGER, head_repo TEXT, head_ref TEXT, base_ref TEXT, unsettled_json TEXT, others_pending INTEGER, ci_json TEXT, ci_passed_json TEXT, poll_started_at TEXT, draft INTEGER NOT NULL DEFAULT 0, title TEXT);

CREATE TABLE publishes (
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
, before_json TEXT);

CREATE TABLE question_files (
  question_id INTEGER NOT NULL REFERENCES questions(id),
  n           INTEGER NOT NULL,
  source      TEXT NOT NULL,         -- the path the asker named
  path        TEXT NOT NULL,         -- Callboard's copy
  text        TEXT NOT NULL,
  PRIMARY KEY (question_id, n)
);

CREATE TABLE questions (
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
  approved_doc INTEGER, pr_ready INTEGER, pr_ready_at TEXT, briefing_id INTEGER, advice TEXT, advice_from TEXT, advice_closed TEXT, offer_text TEXT, offer_briefing INTEGER, approval_note TEXT, lapsed_doc INTEGER, again_for INTEGER,             -- the document version the developer approved
  CHECK (task_id IS NOT NULL OR client IS NOT NULL)
);

CREATE TABLE readers (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  n       INTEGER NOT NULL,
  text    TEXT NOT NULL,
  PRIMARY KEY (task_id, n)
);

CREATE TABLE rejected_signals (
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

CREATE TABLE relays (
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  trigger_key TEXT NOT NULL,
  at          TEXT NOT NULL,
  PRIMARY KEY (task_id, trigger_key)
);

CREATE TABLE repo_folders (
  client  TEXT NOT NULL,
  path    TEXT NOT NULL,
  address TEXT NOT NULL,
  confirmed_at TEXT,                -- when the developer confirmed it over an earlier address: what ran in the folder before that was another repository's; NULL: it had no earlier one
  PRIMARY KEY (client, path)
);

CREATE TABLE reports (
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

CREATE TABLE repos (
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  path          TEXT NOT NULL,
  PRIMARY KEY (initiative_id, path)
);

CREATE TABLE round_change_acks (
  event_id INTEGER PRIMARY KEY,
  task_id  TEXT NOT NULL REFERENCES tasks(id),
  at       TEXT NOT NULL
);

CREATE TABLE rounds (
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  n          INTEGER NOT NULL,
  agent      TEXT NOT NULL,
  role       TEXT NOT NULL,
  verdict    TEXT,
  commit_sha TEXT NOT NULL,
  hash       TEXT NOT NULL,
  written    TEXT,
  seen_at    TEXT NOT NULL, draft_ok INTEGER,
  PRIMARY KEY (task_id, n)
);

CREATE TABLE says (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER NOT NULL,
  agent          TEXT NOT NULL,
  text           TEXT NOT NULL,
  at             TEXT NOT NULL,
  received_at    TEXT,
  receipt        TEXT
);

CREATE TABLE schedule_runs (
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

CREATE TABLE schedules (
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

CREATE TABLE scope (
  initiative_id TEXT NOT NULL REFERENCES initiatives(id),
  pattern       TEXT NOT NULL,
  PRIMARY KEY (initiative_id, pattern)
);

CREATE TABLE session_logs (
  launch_id    INTEGER PRIMARY KEY REFERENCES launches(id),
  task_id      TEXT NOT NULL,
  started_at   TEXT NOT NULL,             -- the latest attempt began
  collected_at TEXT,                      -- every verified file is gone
  files        TEXT NOT NULL,             -- JSON [{path, role, dev, ino, size, mtime, ctime, deleted}]
  kept         TEXT NOT NULL DEFAULT '[]', -- JSON [{path, why}] named but left
  dirs         TEXT NOT NULL DEFAULT '[]', -- JSON [path] empty directories removed
  bytes        INTEGER NOT NULL           -- the deleted files' sizes, summed
);

CREATE TABLE session_usage (
  launch_id INTEGER NOT NULL REFERENCES launches(id),
  path      TEXT NOT NULL,
  ino       INTEGER NOT NULL,
  offset    INTEGER NOT NULL,
  state     TEXT NOT NULL,
  read_at   TEXT NOT NULL,
  PRIMARY KEY (launch_id, path)
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE skill_uses (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  launch_id      INTEGER,
  skill          TEXT NOT NULL,
  how            TEXT NOT NULL,      -- observed | read | declared
  source         TEXT NOT NULL,
  at             TEXT NOT NULL,
  UNIQUE (participant_id, source, skill)
);

CREATE TABLE stack_moves (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES tasks(id),
  on_task    TEXT REFERENCES tasks(id), -- the task whose branch it builds on; NULL: its own base
  target     TEXT NOT NULL,             -- the commit there it is to stand on
  at         TEXT NOT NULL,
  settled_at TEXT
);

CREATE TABLE standing (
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

CREATE TABLE standing_log (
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

CREATE TABLE standing_uses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  standing_id INTEGER NOT NULL REFERENCES standing(id),
  agent       TEXT NOT NULL,
  task_id     TEXT REFERENCES tasks(id), -- NULL: a use that concerns no task
  note        TEXT,
  at          TEXT NOT NULL
);

CREATE TABLE submissions (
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

CREATE TABLE take_backs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  task_id  TEXT NOT NULL,             -- '-' for an item of no task
  agent    TEXT NOT NULL,
  at       TEXT NOT NULL
);

CREATE TABLE task_after (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  after   TEXT NOT NULL REFERENCES tasks(id),
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, after)
);

CREATE TABLE tasks (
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

CREATE TABLE tracked (
  task_id   TEXT NOT NULL REFERENCES tasks(id),
  repo      TEXT NOT NULL,           -- repository root
  rev       TEXT,
  paths     TEXT NOT NULL DEFAULT '', -- comma-separated paths the docs describe; '' for the whole repository
  pinned    TEXT,
  pinned_at TEXT,
  PRIMARY KEY (task_id, repo)
);

CREATE TABLE tracked_worktrees (
  participant_id TEXT NOT NULL REFERENCES participants(id),
  repo           TEXT NOT NULL,
  path           TEXT NOT NULL,
  rev            TEXT NOT NULL,
  created        INTEGER NOT NULL,   -- 1: Callboard created it, so close may remove it
  PRIMARY KEY (participant_id, repo)
);

CREATE TABLE typing_claims (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  agent          TEXT NOT NULL,
  at             TEXT NOT NULL,
  released_at    TEXT
);

CREATE TABLE usage_calls (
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

CREATE TABLE usage_models (
  client  TEXT NOT NULL,
  model   TEXT NOT NULL,
  profile TEXT NOT NULL,
  harness TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (client, model)
);

CREATE TABLE usage_subagents (
  path        TEXT PRIMARY KEY,
  launch_id   INTEGER NOT NULL REFERENCES launches(id),
  agent_type  TEXT,
  description TEXT
);

CREATE TABLE verdict_overrides (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  n       INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (task_id, n)
);

CREATE TABLE worknotes (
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

CREATE TABLE writer_inputs (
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

CREATE TABLE writer_memory_log (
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

CREATE TABLE writer_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  kind        TEXT NOT NULL,         -- structure | voice | readers | decision
  topic       TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  removed_at  TEXT
);

CREATE TABLE writer_questions (
  question_id INTEGER PRIMARY KEY REFERENCES questions(id),
  input_id    INTEGER NOT NULL REFERENCES writer_inputs(id)
);

CREATE TABLE writer_repos (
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

CREATE TABLE writer_sessions (
  launch_id   INTEGER PRIMARY KEY REFERENCES launches(id),
  input_id    INTEGER NOT NULL REFERENCES writer_inputs(id)
);

CREATE INDEX hook_events_launch ON hook_events (launch_id, at);

CREATE INDEX usage_calls_at ON usage_calls (at);

CREATE INDEX usage_calls_launch ON usage_calls (launch_id);
