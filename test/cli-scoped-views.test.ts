// The read-only views show what was asked for, and nothing else: status of
// one task, gc's list for a delegate or a launched session, and a refusal for
// an argument a view does not use. Two workspaces, each with an open and a
// closed task; sessions are named in the environment, so none starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANES } from '../src/cli/access.ts';
import { openDb } from '../src/db.ts';
import { all, run } from '../src/store.ts';
import { setup, type Env } from './helpers.ts';

const DAY = 86_400_000;
const ACME = { CALLBOARD_PARTICIPANT: 'orchard.1.author', CALLBOARD_TASK: 'orchard.1', CALLBOARD_LAUNCH: '901' };
/** Everything that names the other workspace, birch. */
const BIRCH = /birch|quarry|BIRCH/;

/** Workspaces acme (initiative orchard) and birch (initiative quarry): task 1 of each open, task 2 closed 40 days ago with a log due, task 3 closed 10 days ago. */
function world(t: Parameters<typeof setup>[0]): { e: Env; db: ReturnType<typeof openDb> } {
  const e = setup(t);
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  let launch = 900;
  for (const [ws, ini, name] of [['acme', 'orchard', 'Orchard'], ['birch', 'quarry', 'BIRCH work']] as const) {
    const claude = join(e.dir, `${ws}-profile`);
    const folder = join(claude, 'projects', 'w');
    mkdirSync(folder, { recursive: true });
    run(db, 'INSERT INTO clients (name, claude_profile) VALUES (?, ?)', ws, claude);
    const opened = new Date(Date.now() - 50 * DAY).toISOString();
    run(db, 'INSERT INTO initiatives (id, name, client, goal, progress, created_at) VALUES (?, ?, ?, ?, ?, ?)', ini, name, ws, `${ini} goal`, `${ini}.3 is done`, opened);
    for (const [n, days] of [[1, null], [2, 40], [3, 10]] as const) {
      const id = `${ini}.${n}`;
      const closed = days === null ? null : new Date(Date.now() - days * DAY).toISOString();
      run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at, outcome, close_started_at, close_finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, ini, e.repo, `${ini}-b${n}`, `${ini} title ${n}`, opened, closed, closed && 'converged', closed, closed);
      launch++;
      run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, adapter_ref)
        VALUES (?, ?, 'author', 'claude', '/w', ?, ?, 'ended', 'exited', 'cb-gone')`, `${id}.author`, id, `${ini}-author`, claude);
      run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (?, ?, 'ended', 'cb-gone', ?, ?)", launch, `${id}.author`, `s-${launch}`, opened);
      const transcript = join(folder, `s-${launch}.jsonl`);
      writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: opened, message: { role: 'user', content: 'x' } })}\n`);
      run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES (?, ?, ?, 'claude', 'SessionStart', ?)", `h${launch}`, opened, launch, JSON.stringify({ transcript_path: transcript }));
    }
  }
  e.cb('delegate', 'add', 'acme-lead', '--what', 'converged', '--workspace', 'acme');
  return { e, db };
}

/** The lines of one task in a whole status, from its ▸ line to the next task or initiative. */
function taskLines(status: string, id: string): string {
  const ls = status.split('\n');
  const from = ls.findIndex((l) => l.startsWith(`  ▸ ${id} `));
  assert.ok(from >= 0, `${id} is not in:\n${status}`);
  const len = ls.slice(from + 1).findIndex((l) => l.startsWith('  ▸ ') || l.startsWith('■') || l === '');
  return ls.slice(from, len < 0 ? undefined : from + 1 + len).join('\n');
}

const refused = (e: Env, env: Record<string, string>, args: string[], why: RegExp) => {
  const r = e.cbRaw(env, ...args);
  assert.equal(r.status, 2, `${args.join(' ')}: ${r.out}`);
  assert.match(r.out, why, args.join(' '));
  return r.out;
};

test('status <task> prints that task as status does, open or closed, and names no other task', (t) => {
  const { e } = world(t);
  const whole = e.cb('status', '--all');
  for (const [id, others] of [['orchard.1', /orchard\.[23]/], ['orchard.2', /orchard\.[13]/]] as const) {
    const out = e.cb('status', id);
    assert.equal(taskLines(out, id), taskLines(whole, id));
    assert.doesNotMatch(out, BIRCH);
    assert.doesNotMatch(out, others);
    assert.equal(e.cb('status', id, '--workspace', 'acme'), out);
    assert.equal(e.cb('status', '--workspace', 'acme', id), out);
  }
});

test('status refuses a task it does not know, one outside --workspace, and more than one', (t) => {
  const { e } = world(t);
  refused(e, {}, ['status', 'orchard.9'], /^callboard: no task orchard\.9; callboard status --all lists every task/);
  refused(e, {}, ['status', 'quarry.1', '--workspace', 'acme'], /^callboard: no task quarry\.1 in workspace acme/);
  refused(e, {}, ['status', 'orchard.1', 'orchard.2'], /status shows one task at a time/);
  refused(e, {}, ['status', 'orchard.1', '--all'], /leave out --all/);
});

test('status <task> says a task of another workspace it waits for is only that, and sends the advisor\'s and writer\'s tasks to their own status', (t) => {
  const { e, db } = world(t);
  const at = new Date().toISOString();
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('orchard.4', 'orchard', ?, 'orchard-b4', 'later', ?)", e.repo, at);
  run(db, "INSERT INTO task_after (task_id, after, at) VALUES ('orchard.4', 'quarry.1', ?)", at);
  assert.match(e.cb('status'), /queued after quarry\.1/);
  const out = e.cb('status', 'orchard.4');
  assert.match(out, /queued after /);
  assert.doesNotMatch(out, BIRCH);
  for (const who of ['advisor', 'writer']) {
    run(db, 'INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES (?, ?, ?, ?, ?)', who, who, 'acme', who, at);
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', `${who}.1`, who, e.repo, `${who}-b`, at);
    refused(e, {}, ['status', `${who}.1`], new RegExp(`callboard ${who} status --workspace acme`));
  }
});

test('a launched session reads the status of its own workspace\'s tasks only', (t) => {
  const { e } = world(t);
  const out = e.cbRaw(ACME, 'status', 'orchard.2');
  assert.equal(out.status, 0, out.out);
  assert.match(out.out, /▸ orchard\.2 /);
  assert.doesNotMatch(out.out, BIRCH);
  // Another workspace's task is refused in the words an unknown one is.
  const other = refused(e, ACME, ['status', 'quarry.1'], /you can read only your own workspace's tasks; for your own, run: callboard status orchard\.1/);
  assert.equal(refused(e, ACME, ['status', 'nosuch.1'], /own workspace's tasks/), other);
  refused(e, ACME, ['status', 'quarry.1', '--workspace', 'birch'], /you can read only your own workspace's work/);
});

test('the developer\'s gc --dry-run lists every workspace', (t) => {
  const { e } = world(t);
  const out = e.cb('gc', '--dry-run');
  for (const id of ['orchard.2', 'orchard.3', 'quarry.2', 'quarry.3']) assert.ok(out.includes(id), `${id}: ${out}`);
});

test('a delegate\'s gc --dry-run --as lists only the workspaces where it holds a delegation', (t) => {
  const { e } = world(t);
  const out = e.cb('gc', '--dry-run', '--as', 'acme-lead');
  assert.match(out, /^orchard\.2 \(closed 40d ago\)/m);
  assert.match(out, /^ {2}orchard\.3: from /m);
  assert.doesNotMatch(out, BIRCH);
  assert.equal(e.cb('gc', '--as=acme-lead', '--workspace', 'acme', '--dry-run'), out);
  refused(e, {}, ['gc', '--dry-run', '--as', 'acme-lead', '--workspace', 'birch'], /acme-lead holds no delegation in a workspace named birch/);
  refused(e, {}, ['gc', '--dry-run', '--as', 'nobody'], /nobody holds no delegation in any workspace/);
  refused(e, {}, ['gc', '--dry-run', '--as'], /--as <value>' argument missing/);
  // With delegations in both, it sees both, or the one it names.
  e.cb('delegate', 'add', 'acme-lead', '--what', 'park', '--initiative', 'quarry');
  assert.match(e.cb('gc', '--dry-run', '--as', 'acme-lead'), /orchard\.2[\s\S]*quarry\.2/);
  assert.doesNotMatch(e.cb('gc', '--dry-run', '--as', 'acme-lead', '--workspace', 'acme'), BIRCH);
});

test('a launched session\'s gc --dry-run lists only its own workspace, with or without a delegation', (t) => {
  const { e } = world(t);
  const own = (...more: string[]) => {
    const r = e.cbRaw(ACME, 'gc', '--dry-run', ...more);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^orchard\.2 \(closed 40d ago\)/m);
    assert.doesNotMatch(r.out, BIRCH);
  };
  own();
  own('--workspace', 'acme');
  refused(e, ACME, ['gc', '--dry-run', '--workspace', 'birch'], /you can read only your own workspace's work/);
  e.cb('delegate', 'add', 'orchard-author', '--what', 'park', '--workspace', 'acme');
  own();
  own('--as', 'orchard-author');
  refused(e, ACME, ['gc', '--dry-run', '--as', 'acme-lead'], /this session acts only as orchard-author/);
  // The same --as mistakes a terminal is told of.
  refused(e, ACME, ['gc', '--dry-run', '--as'], /--as <value>' argument missing/);
  refused(e, ACME, ['gc', '--dry-run', '--as', 'orchard-author', '--as', 'orchard-author'], /--as names one agent/);
});

test('deleting logs stays the developer\'s: a delegate and a launched session may only list them', (t) => {
  const { e, db } = world(t);
  refused(e, {}, ['gc', '--as', 'acme-lead'], /a delegate only lists the logs: callboard gc --dry-run --as acme-lead/);
  refused(e, ACME, ['gc'], /this is the developer's action/);
  refused(e, ACME, ['gc', '--', '--dry-run'], /this is the developer's action/);
  assert.deepEqual(all(db, 'SELECT * FROM session_logs'), []);
});

test('a view refuses an argument it does not use, and names what does what was asked', (t) => {
  const { e } = world(t);
  for (const [args, why] of [
    [['attention', 'orchard.1'], /attention takes no "orchard\.1".*callboard status <task>.*callboard attention --workspace W/],
    [['delegated', 'orchard.1'], /delegated takes no "orchard\.1".*callboard status <task>.*callboard delegated --workspace W/],
    [['agents', 'orchard.1'], /agents takes no "orchard\.1".*callboard agents --task T/],
    [['usage', 'orchard.1'], /usage takes no "orchard\.1".*callboard usage --where task=T/],
    [['idea', 'list', 'I1'], /idea list takes no "I1".*callboard idea show I<n>/],
    [['schedule', 'list', 'weekly'], /schedule list takes no "weekly".*callboard schedule show <name>/],
    [['gc', '--dry-run', 'orchard.2'], /gc takes no "orchard\.2".*callboard gc --dry-run --workspace W/],
    [['status', '--task', 'orchard.1'], /status takes no --task.*callboard status <task>/],
    [['attention', '--as', 'acme-lead'], /attention takes no --as.*callboard attention --workspace W/],
    // Flags a view took and left unused.
    [['idea', 'list', '--all', '--status', 'done'], /--status.*leave out --all/],
    [['usage', 'export', '--csv', '--rows', 'task'], /usage export takes no --rows.*--where/],
    [['usage', 'export', '--csv', '--top', '3'], /usage export takes no --top/],
    [['usage', '--list-missing', 'pr-guide', '--cols', 'model'], /--list-missing takes no --cols.*--where/],
  ] as [string[], RegExp][]) refused(e, {}, args, why);
  // From a launched session too, where the lane puts --workspace first.
  refused(e, ACME, ['attention', 'orchard.1'], /attention takes no "orchard\.1"/);
});

test('a view refuses a flag given an empty value, as an unset variable in a script gives it, rather than showing everything', (t) => {
  const { e } = world(t);
  const views = [['status'], ['attention'], ['delegated'], ['agents'], ['usage'], ['idea', 'list'], ['schedule', 'list'], ['gc', '--dry-run']];
  const widened: string[] = [];
  for (const args of [...views.flatMap((v) => [[...v, '--workspace='], [...v, '--workspace', '']]), ['agents', '--all', '--task='], ['agents', '--profile='], ['idea', 'list', '--label=']]) {
    const r = e.cbRaw({}, ...args);
    const flag = args.findLast((x) => x.startsWith('--'))!.replace('=', '');
    if (r.status !== 2 || !r.out.includes(`${flag} was given no value: name one, or leave out ${flag}`)) widened.push(`${args.join(' ')}: ${r.status} ${r.out.slice(0, 80)}`);
    assert.ok(r.status === 0 || !BIRCH.test(r.out), r.out);
  }
  assert.deepEqual(widened, []);
  refused(e, {}, ['gc', '--dry-run', '--as='], /--as names one agent/);
  refused(e, {}, ['status', ''], /no task/);
});

test('a view refuses a workspace Callboard does not know, rather than showing it as an empty one', (t) => {
  const { e } = world(t);
  // Every read the lane limits with --workspace, so a view added later is held to this too; then those with a scope of their own, and the developer's.
  const scoped = Object.entries(LANES).flatMap(([cmd, entry]) => 'subs' in entry
    ? [...Object.entries(entry.subs).map(([sub, spec]) => [[cmd, sub], spec] as const), [[cmd], entry.other] as const]
    : [[[cmd], entry] as const]).filter(([, spec]) => spec.lane === 'read' && spec.scope === undefined).map(([words]) => words);
  assert.ok(scoped.some((w) => w.join(' ') === 'idea list') && scoped.some((w) => w.join(' ') === 'attention'), JSON.stringify(scoped));
  const views = [
    // schedule show reads one schedule by name, and refuses from inside a try, which an in-process run cannot follow.
    ...scoped.filter((w) => w.join(' ') !== 'schedule show'),
    ['status'], ['status', '--all'], ['status', 'orchard.1'], ['attention', '--delegated'], ['resources'], ['gc', '--dry-run'], ['pref', 'show'],
    ['digest', 'list'], ['delegate', 'list'], ['instruction', 'list'], ['worknote', 'list'], ['advisor', 'briefings'],
  ];
  const accepted: string[] = [];
  for (const args of views) {
    const r = e.cbRaw({}, ...args, '--workspace', 'acmee');
    if (r.status !== 2 || !/^callboard: no workspace (named )?acmee$/m.test(r.out)) accepted.push(`${args.join(' ')}: ${r.status} ${r.out.slice(0, 80)}`);
  }
  assert.deepEqual(accepted, []);
  // One it knows, with nothing in it, still reads as empty.
  e.cb('workspace', 'set', 'cedar', '--claude', e.dir);
  assert.match(e.cb('attention', '--workspace', 'cedar'), /Nothing needs your attention/);
});
