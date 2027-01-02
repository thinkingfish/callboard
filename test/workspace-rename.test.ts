// What a workspace's rename changes in the database: the rules for each form
// its name takes (src/core/rename.ts), that every column is sorted by them,
// and the transaction itself (src/rename.ts) against a database with every
// table filled for two workspaces, one named like the other's memory-maker.
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { movedPath, RENAME_COLUMNS, type RenamedIds, renameKey, renamePrompt, renameTitle, standingId, standingIds } from '../src/core/rename.ts';
import { ensureAdvisor, ensureMemoryMaker } from '../src/advisor.ts';
import { addDelegation, delegations, scopeOf } from '../src/delegate.ts';
import { rowsFor, setPref } from '../src/prefs.ts';
import { type DB, getSetting, openDb, setSetting } from '../src/db.ts';
import type { Ctx } from '../src/engine.ts';
import { renameProblems, renameWorkspace } from '../src/rename.ts';
import { finishRename, pendingRename } from '../src/renamemoves.ts';
import { all, one, run } from '../src/store.ts';
import { ensureWriter } from '../src/writer.ts';
import { answerPrompt, messagePrompt } from '../src/core/prompts.ts';
import { tempDir } from './helpers.ts';

/** The TEXT columns that hold no workspace's name, or hold it only as history, prose, or a harness's own record. A column in neither list fails the test below: sort it here or in RENAME_COLUMNS. */
const NO_NAME: Record<string, string> = {
  acks: 'commit_sha via by_agent',
  advisor_checks: 'comment status reason findings decision purpose commit_sha',
  advisor_consults: 'item question status reason answer',
  advisor_memory_log: 'action before after prompted_by item',
  advisor_memory_signals: 'spool_name',
  advisor_notes: 'kind topic text source',
  advisor_points: 'name commit_sha text fix_commit answer',
  advisor_proposals: 'action kind topic text because source words item status declined',
  advisor_questions: 'section text answer',
  advisor_sessions: 'item checkout commit_sha',
  base_commits: 'repo commit_sha parents_json tree',
  briefings: 'commit_sha status reason checkout text depth docs_note docs_none docs_dropped audience posted_url post_error brief flagged asked_by why',
  ci_runs: 'request repo branch head base_ref base after_commit after_head after_tree matched_tip asked_by run moot outcome why jobs_json error',
  cleanup_findings: 'key kind subject detail',
  clients: 'claude_profile codex_profile fake_profile color',
  delegate_handoffs: 'agent seen',
  delegate_notes: 'agent text good_until',
  delegations: 'agent kind layer',
  derivations: 'repo remote branch base title note inputs_json status reason',
  digest_cuts: 'day',
  digest_inputs: 'to_rev status',
  digests: 'day until body',
  docs_checked: 'repo rev',
  docs_checks: 'kind subject detail identity problems',
  docs_decisions: 'kind subject decision note',
  docs_reads: 'helped note',
  documents: 'by source path text',
  draft_prs: 'repo url',
  events: 'kind detail',
  github_calls: 'key step what ctx_json',
  handoff_notes: 'text',
  handoffs: 'trigger_key kind branch commit_sha round_hash status hold_reason prefs receipt',
  hook_events: 'spool_name harness event session_id payload',
  idea_answers: 'question answer',
  idea_labels: 'label',
  ideas: 'title brief brief_path blocker_kind blocker first_discussed source status drop_reason',
  initiatives: 'goal progress lifecycle',
  launch_waits: 'via requested_by requested_agent reason short_since not_before',
  launches: 'status adapter_ref harness_session cause prefs temp_dir requested_by requested_agent launcher place',
  messages: 'to_agent spool_name text sent_text status reason decided_by',
  notified: 'kind how',
  overview_readings: 'links members',
  overview_tasks: 'seen commit_sha change_id taken_brief taken_change',
  overview_versions: 'text svg why',
  overviews: 'status shape shape_from taken_links work why reason',
  participants: 'role harness model permission_mode agent_name profile context_json status adapter adapter_ref adapter_tag harness_session state typed_hook hold_since',
  predictions: 'next agent profile reason key mark mark_reason mark_note',
  prefs: 'layer key value because basis_json',
  price_dismissals: 'model',
  private_checks: 'commit_sha names_key remote visibility why hits_json read_from',
  prompt_cursors: 'session_id head',
  prs: 'url repo state merge_commit head_oid base_oid mergeable checks failing_json review_decision fingerprint pushed_oid error linear_history body head_repo head_ref base_ref unsettled_json ci_json ci_passed_json title',
  publishes: 'step commit_sha status error command before_json repo ref over_sha',
  question_files: 'source path text',
  questions: 'text context status answer approval_note answered_via kind commit_sha text_commit title advice advice_from advice_closed offer_text',
  readers: 'text',
  rejected_signals: 'reason payload told',
  relays: 'trigger_key',
  repo_folders: 'path address',
  reports: 'text acked_via outcome',
  repos: 'path',
  rounds: 'agent role verdict commit_sha hash written',
  says: 'agent text receipt',
  schedule_runs: 'until tz status reason merge_head merge_error bare_head bare_since previous',
  schedules: 'name title brief every tz template repo base branch_prefix model pr_policy catch_up readers_json counts_from owed_json',
  scope: 'pattern',
  session_logs: 'files kept dirs',
  session_usage: 'path state',
  settings: 'value',
  skill_uses: 'skill how source',
  stack_moves: 'target',
  standing: 'agent kind topic text source source_on tasks_json ended_by',
  standing_log: 'action by because before after',
  standing_uses: 'agent note',
  submissions: 'revision commit_sha inputs_json note warning rebase_of carry carry_from carry_note',
  take_backs: 'agent',
  tasks: 'branch base name origin brief outcome close_reason template parked_how park_reason park_by merge_place_by skills_off plugins_off',
  tracked: 'repo rev paths pinned',
  tracked_worktrees: 'repo path rev',
  typing_claims: 'agent',
  usage_calls: 'key path model',
  usage_models: 'model profile harness',
  usage_subagents: 'path agent_type description',
  verdict_overrides: 'verdict',
  worknotes: 'agent kind text done_note',
  writer_inputs: 'kind repo from_rev to_rev text status reason',
  writer_memory_log: 'action before after prompted_by',
  writer_notes: 'kind topic text',
  writer_repos: 'repo why checked_rev result',
  former_workspaces: 'name',
};

/** Times say nothing of a workspace. */
const isTime = (c: string) => /(_at|^at|^since)$/.test(c);

interface Column { name: string; type: string; notnull: number; pk: number; dflt_value: string | null }
const tablesOf = (db: DB) => all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
const columnsOf = (db: DB, t: string) => all<Column>(db, `PRAGMA table_info(${t})`);

test('every text column of the schema is sorted: it holds a workspace\'s name in a form a rename knows, or it holds none', () => {
  const db = openDb(':memory:');
  const sorted = new Set([
    ...Object.entries(RENAME_COLUMNS).flatMap(([t, cs]) => Object.keys(cs).map((c) => `${t}.${c}`)),
    ...Object.entries(NO_NAME).flatMap(([t, cs]) => cs.split(' ').map((c) => `${t}.${c}`)),
  ]);
  const there = tablesOf(db).flatMap((t) => columnsOf(db, t).filter((c) => !['INTEGER', 'REAL'].includes(c.type) && !isTime(c.name)).map((c) => `${t}.${c.name}`));
  assert.deepEqual(there.filter((c) => !sorted.has(c)), [], 'sort each in RENAME_COLUMNS (src/core/rename.ts) or NO_NAME');
  assert.deepEqual([...sorted].filter((c) => !there.includes(c)), [], 'no longer in the schema');
  assert.deepEqual(Object.entries(RENAME_COLUMNS).flatMap(([t, cs]) => Object.keys(cs).filter((c) => (NO_NAME[t] ?? '').split(' ').includes(c))), []);
  db.close();
});

/** renameKey for acme renamed to globex, among the seats given and what else there is. */
const keyOf = (ids: RenamedIds, o: { names?: string[]; tasks?: string[]; participants?: string[] } = {}) => (key: string, task: string | null = null) => renameKey(key, {
  from: 'acme', to: 'globex', ids, names: ['acme', ...(o.names ?? [])],
  known: { initiative: new Set(ids.initiative.keys()), task: new Set([...ids.task.keys(), ...(o.tasks ?? [])]), participant: new Set([...ids.participant.keys(), ...(o.participants ?? [])]) },
}, task);

test('a standing ID, a key, a path, a title, and a prompt under the new name', () => {
  for (const [id, want] of [['advisor-acme', 'advisor-globex'], ['advisor-acme-2.advisor', 'advisor-globex-2.advisor'], ['advisor-acme-memory', 'advisor-globex-memory'], ['writer-acme.writer', 'writer-globex.writer'],
    ['advisor-acmes', 'advisor-acmes'], ['acme.1', 'acme.1'], ['acme', 'acme']] as const) assert.equal(standingId(id, 'acme', 'globex'), want);
  // acme's advisor takes the memory-maker's old ID, so the memory-maker goes first; and the other way round.
  assert.deepEqual(standingIds(['advisor-acme', 'advisor-acme-memory'], 'acme', 'acme-memory'), [['advisor-acme-memory', 'advisor-acme-memory-memory'], ['advisor-acme', 'advisor-acme-memory']]);
  assert.deepEqual(standingIds(['advisor-x-memory', 'advisor-x-memory-memory'], 'x-memory', 'x'), [['advisor-x-memory', 'advisor-x'], ['advisor-x-memory-memory', 'advisor-x-memory']]);

  const seats = { initiative: new Map([['advisor-acme', 'advisor-globex']]), task: new Map([['advisor-acme', 'advisor-globex'], ['advisor-acme-2', 'advisor-globex-2']]), participant: new Map([['advisor-acme.advisor', 'advisor-globex.advisor']]) };
  const key = keyOf(seats, { names: ['acme-memory', 'advisor-acme'], tasks: ['demo.1'], participants: ['demo.1.author'] });
  assert.equal(key('ready:advisor-acme-2'), 'ready:advisor-globex-2');
  assert.equal(key('policy:initiative::advisor-acme:check.full:2026'), 'policy:initiative::advisor-globex:check.full:2026');
  assert.equal(key('policy:initiative::advisor-acme-2:check.full:2026'), 'policy:initiative::advisor-acme-2:check.full:2026');
  assert.equal(key('advisor-full:acme'), 'advisor-full:globex');
  assert.equal(key('advisor-waiting:memory:acme'), 'advisor-waiting:memory:globex');
  assert.equal(key('writer-repo:acme:/src/acme'), 'writer-repo:globex:/src/acme');
  assert.equal(key('policy:repo:acme:github.com/acme/app:check.full:2026'), 'policy:repo:globex:github.com/acme/app:check.full:2026');
  assert.equal(key('policy:client::acme:check.full:2026'), 'policy:client::globex:check.full:2026');
  assert.equal(key('refusals_dismissed:lane:advisor-acme.advisor'), 'refusals_dismissed:lane:advisor-globex.advisor');
  assert.equal(key('idle:demo.1:advisor-acme.advisor:working'), 'idle:demo.1:advisor-globex.advisor:working');
  // A neighbour workspace, a repository, a template, or a reason named like one of acme's seats is not that seat.
  for (const same of ['writer-repo:advisor-acme:/src/r', 'advisor-full:advisor-acme', 'memory_maker_problem:advisor-acme', 'policy:client::advisor-acme:check.full:2026', 'policy:repo:advisor-acme:/src/r:check.full:2026', 'policy:repo:acme-memory:advisor-acme:check.full:2026',
    'template:advisor-acme', 'visibility:advisor-acme', 'profile:demo.1.author:advisor-acme', 'ready:demo.1:advisor-acme']) assert.equal(key(same), same);
  for (const same of ['ready:acme', 'advisor-full:acme-memory', 'template:acme', 'price:acme', 'writer-repo:other:acme']) assert.equal(key(same), same);

  const moves = [{ from: '/h/advisors/acme', to: '/h/advisors/globex' }];
  assert.equal(movedPath('/h/advisors/acme/cases/x', moves), '/h/advisors/globex/cases/x');
  assert.equal(movedPath('/h/advisors/acme-memory', moves), '/h/advisors/acme-memory');

  assert.equal(renameTitle('Advisor 2 for workspace acme', 'acme', 'globex'), 'Advisor 2 for workspace globex');
  assert.equal(renameTitle('Advisor for workspace acme', 'acme', 'globex'), 'Advisor for workspace globex');
  assert.equal(renameTitle('Writer for acme', 'acme', 'globex'), 'Writer for globex');
  assert.equal(renameTitle('Talk to acme', 'acme', 'globex'), 'Talk to acme');

  const prompt = (kind: string, text: string) => renamePrompt(kind, text, seats);
  const said = 'Keep the branch advisor-acme unchanged, and /h/advisors/acme/x.md.\nA message from a, the b on task advisor-acme, relayed by the developer (X1):\n  callboard message send --task demo.1 --to advisor-acme.advisor "<text>"';
  // By the developer and by a delegate, edited or not: each has words of its own after the task.
  for (const by of [null, 'lead']) for (const edited of [false, true]) {
    const message = (task: string, to: string) => messagePrompt({ id: 1, message: 2, from: { agent: 'fake-advisor', role: 'advisor', task, participant: to }, text: said, edited, by, toTask: 'demo.1' });
    assert.equal(prompt('message', message('advisor-acme', 'advisor-acme.advisor')), message('advisor-globex', 'advisor-globex.advisor'));
    assert.equal(prompt('message', message('demo.2', 'demo.2.author')), message('demo.2', 'demo.2.author'));
    assert.equal(prompt('message', message('advisor-acme.1', 'advisor-acme.1.author')), message('advisor-acme.1', 'advisor-acme.1.author'), 'an ordinary task of initiative advisor-acme');
  }
  const answer = (task: string) => answerPrompt({ taskId: task } as Parameters<typeof answerPrompt>[0], { id: 1, qid: 3, question: 'Is advisor-acme right?', answer: 'Yes, advisor-acme.' });
  assert.equal(prompt('answer', answer('advisor-acme')), answer('advisor-globex'));
  assert.equal(prompt('answer', answer('advisor-acme.1')), answer('advisor-acme.1'), 'an ordinary task of initiative advisor-acme');
  assert.equal(prompt('advisor-question', answer('advisor-acme')), answer('advisor-acme'));
});

test('every attention key made from a task\'s or a participant\'s ID, or a workspace\'s name, is one a rename knows', () => {
  const src = join(import.meta.dirname, '..', 'src');
  const seats = { initiative: new Map<string, string>(), task: new Map([['advisor-acme', 'advisor-globex']]), participant: new Map([['advisor-acme.advisor', 'advisor-globex.advisor']]) };
  const key = keyOf(seats);
  const kinds = new Map<string, string>();
  const names = new Set<string>();
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.ts'))) {
    for (const m of readFileSync(join(src, f), 'utf8').matchAll(/\bkey: `([^`$]*(?:\$\{p\.why\})?):\$\{(?:\w+\.)*?(t|task|part|p)\.id\}/g)) kinds.set(m[1]!.replace('${p.why}', 'round-cap'), m[2]!);
    for (const m of readFileSync(join(src, f), 'utf8').matchAll(/\bkey: `([^`$]*):\$\{(?:\w+\.)*client\}`/g)) names.add(m[1]!);
  }
  assert.ok(names.size > 0, 'no key that ends with a workspace name found');
  assert.deepEqual([...names].filter((kind) => key(`${kind}:acme`) !== `${kind}:globex`), [], 'add each to renameKey (src/core/rename.ts)');
  assert.ok(kinds.size > 25, `${kinds.size} kinds of key found`);
  const missed = [...kinds].filter(([kind, of]) => {
    const [a, b] = of.startsWith('t') ? ['advisor-acme', 'advisor-globex'] : ['advisor-acme.advisor', 'advisor-globex.advisor'];
    return !['', ':x'].some((after) => key(`${kind}:${a}${after}`) === `${kind}:${b}${after}`);
  });
  assert.deepEqual(missed.map(([k]) => k), [], 'add each to KEY_FIELDS (src/core/rename.ts)');
  // Those whose kind is in a variable.
  for (const kind of ['finished', 'no-go']) assert.equal(key(`${kind}:advisor-acme:R1`), `${kind}:advisor-globex:R1`);
});

/** A context whose tmux runs the sessions named: enough for what a rename asks of it. */
function context(db: DB, up: Record<string, number> = {}): Ctx {
  const adapter = {
    timeouts: 0,
    sessions: () => new Map(Object.keys(up).map((n) => [n, { pid: 1, path: '/' }])),
    status: (n: string) => (n in up ? { alive: true, launchId: up[n] } : null),
  };
  return { db, adapter: adapter as unknown as Ctx['adapter'], out: () => {} };
}

/** A home of its own for this process, with a workspace that has every standing seat, for each name. */
function home(t: TestContext, ...names: string[]): { dir: string; db: DB } {
  const dir = tempDir(t);
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => {
    db.close();
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  });
  for (const n of names) {
    run(db, 'INSERT INTO clients (name, fake_profile) VALUES (?, ?)', n, dir);
    for (const k of ['advisor.harness', 'writer.harness']) run(db, "INSERT INTO prefs (layer, client, scope, key, value, set_at) VALUES ('client', '', ?, ?, 'fake', '')", n, k);
  }
  return { dir, db };
}

/**
 * Adds a row to every table for the workspace, with its name in every column
 * that can hold one, and the bare name in every other text column a check
 * does not limit: what a rename may not touch there.
 */
function fill(db: DB, client: string, n: number): void {
  const id: Record<string, string> = { initiative: `advisor-${client}`, task: `advisor-${client}`, participant: `advisor-${client}.advisor` };
  const idFor = (t: string, c: string) => {
    const ref = all<{ from: string; table: string }>(db, `PRAGMA foreign_key_list(${t})`).find((f) => f.from === c)?.table;
    return ref === 'initiatives' || c === 'initiative' ? id['initiative']! : ref === 'participants' || /participant|advisor$|_by$/.test(c) ? id['participant']! : id['task']!;
  };
  db.exec('PRAGMA foreign_keys = OFF');
  for (const table of tablesOf(db)) {
    if (['clients', 'initiatives', 'tasks', 'participants', 'former_workspaces'].includes(table)) continue;
    const forms = RENAME_COLUMNS[table] ?? {};
    const values: Record<string, string | number> = {};
    for (const c of columnsOf(db, table)) {
      const f = forms[c.name];
      if (c.type === 'INTEGER' || c.type === 'REAL') values[c.name] = 900 + n;
      else if (f === 'name' || f === 'scope') values[c.name] = client;
      else if (f === 'initiative' || f === 'task' || f === 'participant') values[c.name] = idFor(table, c.name);
      else if (f === 'key') values[c.name] = `refusals_dismissed:lane:advisor-${client}.advisor`;
      else if (f === 'path') values[c.name] = join(process.env['CALLBOARD_HOME']!, 'advisors', client, 'cases', 'x');
      else if (f === 'unsent') values[c.name] = `[callboard H${n}]\nThe developer answered your question Q${n} on task advisor-${client}.\nQuestion: q${n}`;
      else if (isTime(c.name)) values[c.name] = '2026-12-01T09:00:00.000Z';
      else values[c.name] = `prose of ${n}`;
    }
    if (table === 'handoffs') Object.assign(values, { status: 'pending', kind: 'answer' });
    if (table === 'prefs' || table === 'delegations') values['layer'] = 'client';
    const cols = Object.keys(values);
    run(db, `INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...Object.values(values));
  }
  db.exec('PRAGMA foreign_keys = ON');
}

const everything = (db: DB) => new Map(tablesOf(db).map((t) => [t, all<Record<string, unknown>>(db, `SELECT rowid AS _row, * FROM ${t} ORDER BY rowid`)]));

test('a rename changes every row of the workspace and none of another\'s, though the other is named like its memory-maker', (t) => {
  const { db } = home(t, 'acme', 'acme-memory');
  ensureAdvisor(db, 'acme', 1);
  ensureAdvisor(db, 'acme', 2);
  ensureWriter(db, 'acme');
  for (const f of [(c: string) => ensureAdvisor(db, c, 1), (c: string) => ensureMemoryMaker(db, c), (c: string) => ensureWriter(db, c)]) f('acme-memory');
  fill(db, 'acme', 1);
  fill(db, 'acme-memory', 2);
  // History: a launch's tmux name and what was sent keep the name they had.
  run(db, "UPDATE launches SET adapter_ref = 'cb0000-advisor-acme-advisor-L901' WHERE id = 901");
  const copied = columnsOf(db, 'handoffs').map((c) => ({ id: '903', trigger_key: "'other'", status: "'sent'" } as Record<string, string>)[c.name] ?? `"${c.name}"`);
  run(db, `INSERT INTO handoffs SELECT ${copied.join(', ')} FROM handoffs WHERE id = 901`);
  const before = everything(db);
  const hasOld = (v: unknown) => typeof v === 'string' && /(?<![\w])acme(?!-memory)/.test(v);
  assert.ok([...before].filter(([, rs]) => rs.some((r) => Object.values(r).some(hasOld))).length > 60, 'the tables are filled');

  assert.deepEqual(renameProblems(context(db), 'acme', 'globex'), []);
  renameWorkspace(context(db), 'acme', 'globex');
  assert.equal(finishRename(db), null);
  assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);

  const after = everything(db);
  const left: string[] = [];
  for (const [table, rs] of after) for (const r of rs) for (const [c, v] of Object.entries(r)) if (hasOld(v)) left.push(`${table}.${c}`);
  assert.deepEqual(left.sort(), ['events.detail', 'events.detail', 'events.detail', 'former_workspaces.name', 'handoffs.prompt', 'launches.adapter_ref'].sort());
  for (const [table, rs] of before) {
    const now = after.get(table)!;
    assert.equal(now.length, rs.length + (table === 'events' || table === 'former_workspaces' ? 1 : 0), `rows of ${table}`);
    for (const r of rs.filter((x) => !Object.values(x).some(hasOld))) assert.deepEqual(now.find((x) => x['_row'] === r['_row']), r, `a row of ${table} that is not acme's`);
  }
  assert.equal(one<{ title: string }>(db, "SELECT title FROM tasks WHERE id = 'advisor-globex-2'")!.title, 'Advisor 2 for workspace globex');
});

test('a name one inside the other renames both ways, each ID moving before its new one is taken', (t) => {
  const { db } = home(t, 'acme');
  for (const f of [ensureAdvisor, ensureMemoryMaker, ensureWriter]) f(db, 'acme');
  const ids = () => all<{ id: string }>(db, 'SELECT id FROM tasks ORDER BY id').map((r) => r.id);
  const was = ids();
  renameWorkspace(context(db), 'acme', 'acme-memory');
  finishRename(db);
  assert.deepEqual(ids(), ['advisor-acme-memory', 'advisor-acme-memory-memory', 'writer-acme-memory']);
  renameWorkspace(context(db), 'acme-memory', 'acme');
  finishRename(db);
  assert.deepEqual(ids(), was);
});

test('a live or launching session of any role refuses it, each with its own way out; a signal left in the spool does too', (t) => {
  const { dir, db } = home(t, 'acme');
  const at = new Date().toISOString();
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", at);
  const pair = (id: string, extra = '') => {
    run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'demo', '/r', ?, 'main', ?, ?)`, id, id, id, at);
    if (extra) run(db, `UPDATE tasks SET ${extra} WHERE id = ?`, id);
    run(db, `INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, status) VALUES (?, ?, 'author', 'fake', '', '', '/w', 'a', '/p', 'running')`, `${id}.author`, id);
  };
  let n = 0;
  const up: Record<string, number> = {};
  const launch = (participant: string, status = 'confirmed') => {
    n++;
    run(db, 'INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, ?, ?, ?)', n, participant, status, `s${n}`, at);
    run(db, "UPDATE participants SET status = 'running', state = 'idle' WHERE id = ?", participant);
    if (status === 'confirmed') up[`s${n}`] = n;
    return n;
  };
  pair('demo.1');
  pair('demo.2');
  pair('demo.3', `closed_at = '${at}', outcome = 'done'`);
  pair('demo.4');
  launch('demo.1.author');
  launch('demo.2.author', 'requested');
  launch('demo.3.author');
  // Its session is gone: it holds nothing.
  delete up[`s${launch('demo.4.author')}`];
  ensureMemoryMaker(db, 'acme');
  launch('advisor-acme-memory.advisor');
  for (const k of [1, 2, 3]) {
    const p = ensureAdvisor(db, 'acme', k);
    run(db, 'INSERT INTO advisor_sessions (participant, client, item, launch_id, assigned_at) VALUES (?, ?, ?, ?, ?)', p.id, 'acme', k === 1 ? 'standby' : 'briefing:demo.1', launch(p.id), at);
  }
  run(db, "INSERT INTO briefings (task_id, round, client, status, commit_sha, advisor, created_at) VALUES ('demo.2', 1, 'acme', 'briefing', 'c0ffee', 'advisor-acme-3.advisor', ?)", at);
  run(db, "INSERT INTO prefs (layer, client, scope, key, value, set_at) VALUES ('client', '', 'acme', 'writer', 'on', ?)", at);
  launch(ensureWriter(db, 'acme').id);

  const [text, ...more] = renameProblems(context(db, up), 'acme', 'globex');
  assert.deepEqual(more, []);
  const line = (who: string) => text!.split('\n').find((l) => l.startsWith(`  ${who} `)) ?? '';
  assert.match(line('demo.1.author'), /running\): callboard park demo\.1$/);
  assert.match(line('demo.2.author'), /starting\): callboard park demo\.2$/);
  assert.match(line('demo.3.author'), /callboard close demo\.3$/);
  assert.equal(line('demo.4.author'), '');
  assert.match(line('advisor-acme-memory.advisor'), /memory-maker: it ends by itself .*; if it is stuck: callboard advisor restart --workspace acme, which ends the pool's sessions too/);
  assert.match(line('advisor-acme.advisor'), /on standby: callboard pref set --workspace acme advisor\.standby 0; the next pass then ends it/);
  assert.match(line('advisor-acme-2.advisor'), /advisor\.standby 0, then callboard advisor free advisor-acme-2\.advisor/);
  assert.match(line('advisor-acme-3.advisor'), /an advisor: it is writing the briefing on demo\.2\. Let it finish, then try again; to keep the pool from starting another: callboard pref set --workspace acme advisor\.standby 0$/);
  assert.match(line('writer-acme.writer'), /callboard pref set --workspace acme writer off; it finishes its input/);
  // What was set comes back as it was set, and what was not is unset again.
  assert.match(text!, /callboard pref unset --workspace <new> advisor\.standby\n {2}callboard pref set --workspace <new> writer on$/);
  assert.throws(() => renameWorkspace(context(db, up), 'acme', 'globex'), /callboard park demo\.1/);
  assert.equal(pendingRename(db), null);

  // With the sessions gone and the launch settled, only the signal is left.
  run(db, "UPDATE launches SET status = 'failed' WHERE status = 'requested'");
  const file = join(dir, 'spool', 'acme');
  mkdirSync(file, { recursive: true });
  writeFileSync(join(file, '000000000000001-pr-00000000.json'), JSON.stringify({ kind: 'pr', task: 'demo.1' }));
  assert.match(renameProblems(context(db), 'acme', 'globex').join('\n'), /1 signal from workspace acme's sessions waits/);
  run(db, 'DELETE FROM launches');
  assert.throws(() => renameWorkspace(context(db), 'acme', 'globex'), /1 signal/);
  setSetting(db, 'unrelated', 'acme');
});

test('an ordinary initiative that has the ID of another workspace\'s second advisor task, or would, is left alone, with all that names it', (t) => {
  const { db } = home(t, 'acme', 'other');
  ensureAdvisor(db, 'acme', 1);
  ensureAdvisor(db, 'acme', 2);
  const at = '2026-12-01T09:00:00.000Z';
  // Initiatives and tasks have IDs of their own: these are other's, and one of acme's own.
  for (const [id, client] of [['advisor-acme-2', 'other'], ['advisor-globex-2', 'other'], ['advisor-acme-memory', 'acme']] as const) {
    run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', id, 'Advisor 2 for workspace acme', client, at);
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, '/r', ?, 'main', 'Advisor for workspace acme', ?)", `${id}.1`, id, id, at);
    run(db, "INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, status) VALUES (?, ?, 'author', 'fake', '', '', '/w', 'a', '/p', 'planned')", `${id}.1.author`, `${id}.1`);
    run(db, "INSERT INTO repos (initiative_id, path) VALUES (?, '/r')", id);
    run(db, "INSERT INTO ideas (client, initiative, title, first_discussed, status, created_at, updated_at) VALUES (?, ?, 'x', '2026-12-01', 'open', ?, ?)", client, id, at, at);
    run(db, "INSERT INTO notified (key, kind, at, how) VALUES (?, 'policy', ?, 'pushed')", `policy:initiative::${id}:check.full:${at}`, at);
    run(db, "INSERT INTO handoffs (task_id, to_participant, trigger_key, kind, branch, base_round, prompt, status, created_at) VALUES (?, ?, 'k', 'k', 'b', 0, ?, 'pending', ?)", `${id}.1`, `${id}.1.author`, `Queue it with callboard task add ${id}, in initiative ${id}.`, at);
  }
  const tables = ['repos', 'ideas', 'notified', 'handoffs'];
  const theirs = () => JSON.stringify([
    all(db, "SELECT * FROM initiatives WHERE id NOT IN ('advisor-acme', 'advisor-globex') ORDER BY id").map((r) => ({ ...(r as object), client: null })),
    all(db, "SELECT * FROM tasks WHERE id LIKE '%.1' ORDER BY id"), all(db, "SELECT * FROM participants WHERE role = 'author' ORDER BY id"),
    ...tables.map((x) => all<Record<string, unknown>>(db, `SELECT * FROM ${x} ORDER BY rowid`).map((r) => ({ ...r, client: null }))),
  ]);
  const before = theirs();
  assert.deepEqual(renameProblems(context(db), 'acme', 'globex'), []);
  renameWorkspace(context(db), 'acme', 'globex');
  finishRename(db);
  assert.equal(theirs(), before);
  assert.deepEqual(all<{ id: string }>(db, "SELECT id FROM tasks WHERE id NOT LIKE '%.1' ORDER BY id").map((r) => r.id), ['advisor-globex', 'advisor-globex-2']);
});

test('preferences and delegations on a standing initiative go with it, and a later initiative of its old ID has none', (t) => {
  const { db } = home(t, 'acme', 'other');
  ensureAdvisor(db, 'acme', 1);
  ensureWriter(db, 'acme');
  const at = '2026-12-01T09:00:00.000Z';
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?), ('advisor-acme-2', 'Theirs', 'other', ?)", at, at);
  for (const ini of ['advisor-acme', 'writer-acme', 'demo', 'advisor-acme-2']) {
    setPref(db, { layer: 'initiative', scope: ini }, 'review.max-rounds', '7');
    addDelegation(db, 'lead', ['converged'], scopeOf(db, { initiative: ini }));
  }
  // A repository may be called what the initiative is.
  run(db, "INSERT INTO prefs (layer, client, scope, key, value, set_at) VALUES ('repo', 'acme', 'advisor-acme', 'review.max-rounds', '9', ?)", at);
  renameWorkspace(context(db), 'acme', 'globex');
  finishRename(db);
  const scopes = (table: string) => all<{ s: string }>(db, `SELECT layer || ' ' || client || ' ' || scope AS s FROM ${table} WHERE layer != 'client' ORDER BY s`).map((r) => r.s);
  assert.deepEqual(scopes('prefs'), ['initiative  advisor-acme-2', 'initiative  advisor-globex', 'initiative  demo', 'initiative  writer-globex', 'repo globex advisor-acme']);
  assert.deepEqual(scopes('delegations'), ['initiative globex advisor-globex', 'initiative globex demo', 'initiative globex writer-globex', 'initiative other advisor-acme-2']);
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('advisor-acme', 'New work', 'other', ?)", at);
  assert.deepEqual(rowsFor(db, { initiative: 'advisor-acme' }), []);
  assert.deepEqual(delegations(db, 'other').map((d) => d.scope), ['advisor-acme-2']);
});

test('a neighbour workspace named like a seat keeps its keys', (t) => {
  const { db } = home(t, 'acme', 'advisor-acme');
  ensureAdvisor(db, 'acme', 1);
  const keys = ['writer-repo:advisor-acme:/src/r', 'advisor-full:advisor-acme', 'policy:client::advisor-acme:check.full:2026'];
  for (const k of keys) run(db, "INSERT INTO notified (key, kind, at, how) VALUES (?, 'x', '2026', 'pushed')", k);
  setSetting(db, 'memory_maker_problem:advisor-acme', 'theirs');
  renameWorkspace(context(db), 'acme', 'globex');
  assert.deepEqual(all<{ key: string }>(db, 'SELECT key FROM notified ORDER BY rowid').map((r) => r.key), keys);
  assert.equal(getSetting(db, 'memory_maker_problem:advisor-acme', ''), 'theirs');
});

test('a name too long for a folder or a tmux session is refused before anything changes', (t) => {
  const { dir, db } = home(t, 'acme');
  ensureAdvisor(db, 'acme', 1);
  mkdirSync(join(dir, 'advisors', 'acme'), { recursive: true });
  const before = JSON.stringify([...everything(db)]);
  for (const n of [65, 256]) assert.throws(() => renameWorkspace(context(db), 'acme', 'x'.repeat(n)), /at most 64/);
  assert.equal(JSON.stringify([...everything(db)]), before);
  assert.equal(pendingRename(db), null);
  assert.ok(existsSync(join(dir, 'advisors', 'acme')));
  renameWorkspace(context(db), 'acme', 'x'.repeat(64));
  assert.equal(finishRename(db), null);
});

test('a folder that cannot be looked at is not taken for one that is gone: planning refuses it, and an unfinished move waits for it', { skip: process.getuid?.() === 0 ? 'root reads everything' : false }, (t) => {
  const { dir, db } = home(t, 'acme');
  ensureAdvisor(db, 'acme', 1);
  const parent = join(dir, 'advisors');
  mkdirSync(join(parent, 'acme'), { recursive: true });
  writeFileSync(join(parent, 'acme', 'kept.md'), 'kept\n');
  const locked = (f: () => void) => {
    chmodSync(parent, 0o000);
    try {
      f();
    } finally {
      chmodSync(parent, 0o700);
    }
  };
  const before = JSON.stringify([...everything(db)]);
  locked(() => assert.throws(() => renameWorkspace(context(db), 'acme', 'globex'), /cannot look at .*advisors.*EACCES/s));
  assert.equal(JSON.stringify([...everything(db)]), before);

  renameWorkspace(context(db), 'acme', 'globex');
  locked(() => assert.match(finishRename(db)?.moves.map((m) => m.why).join() ?? 'nothing left to move', /EACCES/));
  assert.ok(pendingRename(db), 'the workspace is still held');
  assert.equal(finishRename(db), null);
  assert.equal(readFileSync(join(parent, 'globex', 'kept.md'), 'utf8'), 'kept\n');
});

/** One of each kind of key that names the workspace or one of its seats, with its table and the task its row names. */
function keysOf(client: string): { table: string; key: string; task: string | null }[] {
  const task = `advisor-${client}`;
  const seat = `${task}.advisor`;
  const at = '2026-12-01T09:00:00.000Z';
  return [
    ...[`advisor-full:${client}`, `advisor-waiting:memory:${client}`, `writer-repo:${client}:/src/r`, `policy:client::${client}:check.full:${at}`, `policy:repo:${client}:/src/r:check.full:${at}`, `policy:repo:${client}:git.example.com:8022/a/b:check.full:${at}`,
      `policy:initiative::${task}:check.full:${at}`].map((key) => ({ table: 'notified', key, task: null })),
    ...[`ready:${task}`, `stopped:${seat}:42`, `idle:${task}:${seat}:working`, `waiting:${task}:${seat}`, `waiting:${task}:${at}`, `cleanup:idle:${task}:${at}`].map((key) => ({ table: 'notified', key, task })),
    ...[`memory_maker_problem:${client}`, `refusals_dismissed:lane:${seat}`, `private-check-owed:${task}`].map((key) => ({ table: 'settings', key, task: null })),
  ];
}

const keysIn = (db: DB) => [...all<{ key: string }>(db, 'SELECT key FROM notified'), ...all<{ key: string }>(db, "SELECT key FROM settings WHERE key LIKE 'memory_maker_%' OR key LIKE 'refusals_%' OR key LIKE 'private-check%'")].map((r) => r.key).sort();

function addKeys(db: DB, client: string): void {
  for (const k of keysOf(client)) {
    if (k.table === 'settings') setSetting(db, k.key, 'x');
    else run(db, "INSERT INTO notified (key, kind, task_id, at, how) VALUES (?, 'x', ?, '2026', 'pushed')", k.key, k.task);
  }
}

test('of two workspaces whose names differ by a colon and what follows it, each keeps its keys when the other is renamed', (t) => {
  const { db } = home(t, 'acme', 'acme:west');
  const keys = (...names: string[]) => names.flatMap((n) => keysOf(n).map((k) => k.key)).sort();
  for (const n of ['acme', 'acme:west']) {
    ensureAdvisor(db, n, 1);
    addKeys(db, n);
  }
  renameWorkspace(context(db), 'acme', 'globex');
  finishRename(db);
  assert.deepEqual(keysIn(db), keys('globex', 'acme:west'));
  renameWorkspace(context(db), 'globex', 'acme');
  finishRename(db);
  renameWorkspace(context(db), 'acme:west', 'north');
  finishRename(db);
  assert.deepEqual(keysIn(db), keys('acme', 'north'));
});

test('a key takes its new name though another seat\'s key has it still, both ways', (t) => {
  const { db } = home(t, 'acme');
  ensureAdvisor(db, 'acme', 1);
  ensureMemoryMaker(db, 'acme');
  const seatKeys = (...ids: string[]) => ids.flatMap((id) => [`ready:${id}`, `stopped:${id}.advisor:1`]).sort();
  for (const id of ['advisor-acme', 'advisor-acme-memory']) for (const k of seatKeys(id)) run(db, "INSERT INTO notified (key, kind, task_id, at, how) VALUES (?, 'x', ?, '2026', 'pushed')", k, id);
  for (const [from, to] of [['acme', 'acme-memory'], ['acme-memory', 'acme']] as const) {
    renameWorkspace(context(db), from, to);
    finishRename(db);
    assert.deepEqual(keysIn(db), seatKeys(`advisor-${to}`, `advisor-${to}-memory`));
  }
});

test('a key that may be either of two workspaces\' refuses the rename, and nothing changes', (t) => {
  const { db } = home(t, 'acme', 'acme:/x');
  run(db, "INSERT INTO notified (key, kind, at, how) VALUES ('writer-repo:acme:/x:/r', 'x', '2026', 'pushed')");
  const before = JSON.stringify([...everything(db)]);
  assert.throws(() => renameWorkspace(context(db), 'acme', 'globex'), /writer-repo:acme:\/x:\/r.*acme:\/x.*cannot tell/s);
  assert.equal(JSON.stringify([...everything(db)]), before);
});

test('the lines Callboard wrote in an unsent prompt follow a workspace whose name has spaces', (t) => {
  const { db } = home(t, 'odd name');
  ensureAdvisor(db, 'odd name', 1);
  const text = 'Keep advisor-odd name as it is.';
  const message = (id: string) => messagePrompt({ id: 1, message: 2, from: { agent: 'fake-advisor', role: 'advisor', task: id, participant: `${id}.advisor` }, text, edited: true, by: null, toTask: 'demo.1' });
  const answer = (id: string) => answerPrompt({ taskId: id } as Parameters<typeof answerPrompt>[0], { id: 1, qid: 3, question: text, answer: text });
  for (const [kind, prompt] of [['message', message('advisor-odd name')], ['answer', answer('advisor-odd name')]] as const) {
    run(db, "INSERT INTO handoffs (task_id, to_participant, trigger_key, kind, branch, base_round, prompt, status, created_at) VALUES ('advisor-odd name', 'advisor-odd name.advisor', ?, ?, 'b', 0, ?, 'pending', '2026')", kind, kind, prompt);
  }
  renameWorkspace(context(db), 'odd name', 'globex');
  assert.deepEqual(all<{ prompt: string }>(db, 'SELECT prompt FROM handoffs ORDER BY id').map((r) => r.prompt), [message('advisor-globex'), answer('advisor-globex')]);
});
