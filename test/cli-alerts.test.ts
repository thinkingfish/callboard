// What attention lists, and does not, about turns and refused signals: an
// idle turn is dated from when a pass saw it begin, never from the turn
// before it; and a signal Callboard refused names its task and its
// workspace, for the developer's view and for the workspace's own, which
// never says what another workspace holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from '../src/spawn.ts';
import { laneDirName } from '../src/core/lanes.ts';
import { advance, basicInitiative, rows, seededPair, setup, type Env } from './helpers.ts';

test('a turn that began since the last pass is not listed as idle from the turn before it (I359)', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('draft.md', 'one\n');
  s.submit();
  s.review('findings');
  // The author has worked for 31 minutes since the pass that saw the findings; the reviewer has been idle as long.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const then = new Date(Date.now() - 31 * 60_000).toISOString();
  db.prepare('UPDATE predictions SET at = ?').run(then);
  db.prepare("INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES ('demo.1.reviewer', 'confirmed', 'ref', ?)").run(then);
  db.prepare("UPDATE participants SET status = 'running', state = 'idle', state_at = ?, adapter_ref = 'ref', verified = 1 WHERE id = 'demo.1.reviewer'").run(then);
  db.close();
  const reviewer = rows<{ agent_name: string }>(e, "SELECT agent_name FROM participants WHERE id = 'demo.1.reviewer'")[0]!.agent_name;
  const author = rows<{ agent_name: string }>(e, "SELECT agent_name FROM participants WHERE id = 'demo.1.author'")[0]!.agent_name;
  // The author's round lands: the reviewer's turn, which no pass has seen yet.
  e.git('review-note', '--as', author, '--role', 'author', '--branch', s.branch, '--replies-to', '1', '-m', 'Fixed.');
  assert.doesNotMatch(e.cb('attention'), /\[idle\]/);

  // A pass records the turn (here by hand: no tmux session stands behind the reviewer): it is idle from then on.
  const at = new DatabaseSync(join(e.home, 'callboard.db'));
  at.prepare("UPDATE participants SET status = 'planned' WHERE id = 'demo.1.reviewer'").run();
  e.cb('tick');
  at.prepare("UPDATE participants SET status = 'running', state = 'idle', state_at = ? WHERE id = 'demo.1.reviewer'").run(then);
  at.close();
  assert.doesNotMatch(e.cb('attention'), /\[idle\]/);
  advance(e, 31 * 60_000);
  const began = rows<{ at: string }>(e, 'SELECT at FROM predictions ORDER BY id DESC LIMIT 1')[0]!.at;
  assert.ok(e.cb('attention').includes(`${reviewer} has been idle on its turn since ${began}`), e.cb('attention'));
});

/** Workspace acme with demo.1 and demo.2, workspace beta with other.1, planned: no session runs, so none can be told. */
function world(e: Env): void {
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two', '--brief', 'x');
  e.cb('workspace', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Other', '--repo', e.repo);
  e.cb('task', 'add', 'other', '--repo', e.repo, '--branch', 'feat/beta', '--brief', 'x');
  for (const x of ['demo.1', 'demo.2', 'other.1']) e.cb('plan', x, '--template', 'fakepair');
}

let n = 0;
/** An entry in the spool, or in a workspace's lane directory of it. */
function spool(e: Env, data: Record<string, unknown>, lane?: string): void {
  const dir = lane ? join(e.home, 'spool', laneDirName(lane)) : join(e.home, 'spool');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${String(++n).padStart(15, '0')}-${String(data['kind'])}-aaaa.json`), JSON.stringify(data));
}

test('a refused signal names its task, and shows in its workspace\'s view and no other\'s (I16, I85)', (t) => {
  const e = setup(t);
  world(e);
  const base = e.git('rev-parse', 'main');
  // From a session, from the developer's shell with --as, and a message from a lane.
  spool(e, { kind: 'submit', task: 'demo.1', participant: 'demo.1.author', revision: 'HEAD', cwd: e.repo, commit: base, inputs: ['missing.md'] });
  spool(e, { kind: 'done', task: 'demo.2', as: 'fake-author', text: 'done' });
  spool(e, { kind: 'message', task: 'demo.1', participant: 'demo.1.author', to: 'demo.1.reviewer', text: 'hello' }, 'acme');
  e.cb('tick');
  for (const out of [e.cb('attention'), e.cb('attention', '--workspace', 'acme')]) {
    assert.equal(out.match(/\[signal-rejected\] Initiative demo · demo\.1/g)?.length, 2, out);
    assert.equal(out.match(/\[signal-rejected\] Initiative demo · demo\.2/g)?.length, 1, out);
  }
  assert.doesNotMatch(e.cb('attention', '--workspace', 'beta'), /signal-rejected/);
});

test('a lane\'s refused signal is its own workspace\'s, and never says there what another workspace holds', (t) => {
  const e = setup(t);
  world(e);
  spool(e, { kind: 'message', task: 'demo.1', participant: 'demo.1.author', to: 'other.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'message', task: 'demo.1', participant: 'demo.1.author', to: 'nope.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'ask', task: 'other.1', participant: 'demo.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'ask', task: 'nope.1', participant: 'demo.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'ask', task: 'demo.1', participant: 'other.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'ask', task: 'demo.1', participant: 'nope.1.author', text: 'hello' }, 'acme');
  e.cb('tick');
  const own = e.cb('attention', '--workspace', 'acme');
  assert.equal(own.match(/\[signal-rejected\]/g)?.length, 6, own);
  // A task or session of another workspace reads as one that does not exist.
  const like = (s: string) => own.split('\n').filter((l) => l.includes(s)).map((l) => l.replaceAll(s, 'X').trim());
  assert.deepEqual(like('other.1.author'), like('nope.1.author'));
  assert.deepEqual(like('ask for other.1 '), like('ask for nope.1 '));
  assert.equal(like('ask for other.1 ').length, 1);
  assert.doesNotMatch(own, /not workspace acme's/);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'beta'), /signal-rejected/);
  // The developer's own view says it all.
  assert.match(e.cb('attention'), /names participant other\.1\.author, which is not workspace acme's/);
  // With sessions on both sides, only the lane's own is told, and in the same words.
  e.cb('delivery', 'on', 'demo');
  e.cb('delivery', 'on', 'other');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE participants SET status = 'running' WHERE role = 'author'").run();
  db.close();
  spool(e, { kind: 'message', task: 'demo.1', participant: 'demo.1.author', to: 'other.1.author', text: 'hello' }, 'acme');
  spool(e, { kind: 'ask', task: 'demo.1', participant: 'other.1.author', text: 'hello' }, 'acme');
  e.cb('tick');
  const told = rows<{ to_participant: string; prompt: string }>(e, "SELECT to_participant, prompt FROM handoffs WHERE kind = 'signal-rejected'");
  assert.deepEqual(told.map((h) => h.to_participant), ['demo.1.author']);
  assert.match(told[0]!.prompt, /\nWhy: no session other\.1\.author in workspace acme; name one as <task>\.<role>, for example demo\.2\.author\n/);
});

test('a refusal says the same of another workspace\'s names as of names nobody has, whatever the sender wrote (I303)', (t) => {
  const e = setup(t);
  world(e);
  const lib = join(e.dir, 'lib');
  execFileSync('git', ['clone', '-q', e.repo, lib], { stdio: 'pipe' });
  e.cb('task', 'add', 'other', '--repo', lib, '--branch', 'feat/lib', '--brief', 'x');
  const base = e.git('rev-parse', 'main');
  const from = { task: 'demo.1', participant: 'demo.1.author' };
  // Each names X: a task beta has (other.1), then one nobody has.
  const probes: ((x: string) => Record<string, unknown>)[] = [
    // The role is missing from both, so no participant answers to either.
    (x) => ({ kind: 'message', ...from, to: `${x}.worker`, text: 'hello' }),
    (x) => ({ kind: 'submit', ...from, revision: 'HEAD', cwd: e.repo, git_common_dir: join(e.repo, '.git'), commit: base, inputs: [`${x}/draft.md`] }),
    (x) => ({ kind: 'done', task: x, text: 'done' }),
    (x) => ({ kind: 'ask', task: 'demo.1', participant: `${x}.author`, text: '' }),
    (x) => ({ kind: 'pr', ...from, url: x }),
  ];
  for (const probe of probes) for (const x of ['other.1', 'nope.1']) spool(e, probe(x), 'acme');
  // A branch another workspace's task has: guessing that task's name does not confirm it.
  spool(e, { kind: 'derive', ...from, note: 'go on other.2', repo: lib, branch: 'feat/lib' }, 'acme');
  e.cb('tick');
  const told = rows<{ told: string }>(e, 'SELECT COALESCE(told, reason) AS told FROM rejected_signals ORDER BY id').map((r) => r.told);
  assert.equal(told.length, 2 * probes.length + 1, told.join('\n'));
  for (let i = 0; i < probes.length; i++) assert.equal(told[2 * i]!.replaceAll('other.1', 'X'), told[2 * i + 1]!.replaceAll('nope.1', 'X'));
  assert.equal(told.at(-1), 'it conflicts with work outside this workspace; the developer can see the details');
  assert.match(e.cb('attention'), /feat\/lib in .* is already task other\.2/);
  const own = e.cb('attention', '--workspace', 'acme');
  assert.match(own, /no session other\.1\.worker in workspace acme/);
  assert.doesNotMatch(own, /already task/);
});

test('a participant the lane does not have is told of to the session that sent it, whether another workspace has it or nobody does (I303)', (t) => {
  const e = setup(t);
  world(e);
  e.cb('delivery', 'on', 'demo');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const launch = db.prepare("INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES ('demo.1.author', 'confirmed', 'ref', ?)").run(new Date().toISOString()).lastInsertRowid;
  db.prepare("UPDATE participants SET status = 'running' WHERE id = 'demo.1.author'").run();
  db.close();
  for (const x of ['other.1.author', 'nope.1.author']) spool(e, { kind: 'ask', task: 'demo.1', participant: x, launch: String(launch), text: 'hello' }, 'acme');
  e.cb('tick');
  const got = rows<{ client: string; task_id: string; participant_id: string | null; told: string; prompt: string | null }>(e,
    `SELECT r.client, r.task_id, r.participant_id, r.told, h.prompt FROM rejected_signals r LEFT JOIN handoffs h ON h.id = r.handoff_id ORDER BY r.id`)
    .map((r) => ({ ...r, told: r.told.replace(/(other|nope)\.1/, 'X'), prompt: r.prompt?.replace(/(other|nope)\.1/, 'X').replace(/H\d+/g, 'H') ?? null }));
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], got[1]);
  assert.equal(got[0]!.participant_id, 'demo.1.author');
  assert.match(got[0]!.prompt!, /unknown participant X\.author/);
});
