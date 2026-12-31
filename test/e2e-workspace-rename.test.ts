// callboard workspace rename with sessions, on the fake harness: it refuses
// while a pair's, an advisor's, and the writer's run, the commands it prints
// are enough to end them, and the workspace goes on under the new name; and
// a start and a rename that cross, in either order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureAdvisor } from '../src/advisor.ts';
import { openDb } from '../src/db.ts';
import { onPausePoint } from '../src/faults.ts';
import { bwrapStatus } from '../src/lanes.ts';
import { run } from '../src/store.ts';
import { agentDid, basicInitiative, openGate, ROOT, rows, setup, type Env } from './helpers.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : false;

const launches = (e: Env, participant: string) => rows<{ id: number; status: string; adapter_ref: string }>(e, 'SELECT id, status, adapter_ref FROM launches WHERE participant_id = ? ORDER BY id', participant);
const confirmed = (e: Env, participant: string) => launches(e, participant).at(-1)?.status === 'confirmed';
const idle = (e: Env, participant: string) => rows(e, "SELECT 1 FROM participants WHERE id = ? AND status = 'running' AND state = 'idle'", participant).length === 1;

/** Sets up the workspace's advisor, as its first briefing would, with a note in its memory and a file in its folder. */
function advisor(e: Env): void {
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    ensureAdvisor(db, 'acme');
    run(db, "INSERT INTO advisor_notes (client, kind, topic, text, source, created_at, updated_at) VALUES ('acme', 'asks', 'retries', 'Asks how a limit was chosen.', 'advisor', '2026-12-01T09:00:00.000Z', '2026-12-01T09:00:00.000Z')");
  } finally {
    db.close();
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  }
  mkdirSync(join(e.home, 'advisors', 'acme'), { recursive: true });
  writeFileSync(join(e.home, 'advisors', 'acme', 'kept.md'), 'kept\n');
}

test('with a pair, an advisor on standby, and the writer running, the rename names each; the commands it prints end them, and the workspace goes on under the new name', async (t) => {
  const e = setup(t);
  const note = { match: 'The developer is parking task', do: [{ cb: ['handoff-note', '--task', '{task}', '--file', '-'], input: 'the draft is half done\n' }] };
  const prof = e.profile('acme', { author: [{ match: 'This session resumes your part', do: [] }, note, { match: 'You are the author', do: [] }] });
  writeFileSync(join(prof, 'advisor.script.json'), '[]');
  writeFileSync(join(prof, 'writer.script.json'), JSON.stringify([{ match: "the developer's request, in their words", do: [{ gate: 'request' }, { cb: ['writer', 'close', '{input}', '--because', 'No doc says otherwise.'] }] }]));
  const task = basicInitiative(e, { profileDir: prof, delivery: 'on' });
  for (const k of ['advisor.harness', 'writer.harness']) e.cb('pref', 'set', '--workspace', 'acme', k, 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '1');
  e.cb('pref', 'set', '--workspace', 'acme', 'writer', 'on');
  advisor(e);
  e.cb('writer', 'ask', '--workspace', 'acme', 'Say how to restart the watcher.');
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task, '--role', 'author');
  const all = [`${task}.author`, 'advisor-acme.advisor', 'writer-acme.writer'];
  await e.tickUntil('all three sessions up', () => all.every((p) => confirmed(e, p)) && idle(e, all[0]!) && idle(e, all[1]!) && agentDid(prof, 'waiting', { role: 'writer', detail: 'request' }) > 0);

  const r = e.cbRaw({}, 'workspace', 'rename', 'acme', 'globex');
  assert.notEqual(r.status, 0);
  for (const p of all) assert.ok(r.out.includes(`  ${p} (L`), `${p} is named:\n${r.out}`);
  assert.match(e.cb('workspace', 'list'), /^acme:/m);

  // What it printed, and nothing else: each session's own line, then, after the rename, those that put the preferences back.
  const commands = (text: string, line: RegExp) => text.split('\n').filter((l) => line.test(l)).map((l) => /callboard ([^;,]+)/.exec(l)![1]!.trim());
  const now = commands(r.out, /^ {2}\S+ \(L/);
  assert.deepEqual(now, [`park ${task}`, 'pref set --workspace acme advisor.standby 0', 'pref set --workspace acme writer off']);
  const back = commands(r.out, /--workspace <new>/);
  assert.equal(back.length, 2);
  for (const c of now) e.cb(...c.split(' '));
  openGate(prof, 'request');
  await e.tickUntil('every session ended', () => e.sessions().length === 0);
  const before = launches(e, all[1]!).length;

  const out = e.cb('workspace', 'rename', 'acme', 'globex');
  assert.ok(existsSync(join(e.home, 'advisors', 'globex', 'kept.md')));
  for (const c of back) e.cb(...c.replace('<new>', 'globex').split(' '));
  const resume = commands(out, /^ {2}callboard resume/);
  assert.deepEqual(resume, [`resume ${task}`]);
  for (const c of resume) e.cb(...c.split(' '));
  e.cb('writer', 'ask', '--workspace', 'globex', 'Say how to stop the watcher.');
  await e.tickUntil('the sessions up under the new name', () => confirmed(e, `${task}.author`) && launches(e, `${task}.author`).length === 2 && confirmed(e, 'advisor-globex.advisor') && launches(e, 'advisor-globex.advisor').length > before
    && rows(e, "SELECT 1 FROM writer_inputs WHERE id = 2 AND status = 'closed'").length === 1);
  assert.ok(e.sessions().some((s) => s.includes('-advisor-globex-advisor-')), e.sessions().join(' '));
  assert.ok(!e.sessions().some((s) => s.includes('acme')));
  assert.match(e.cb('advisor', 'memory', '--workspace', 'globex'), /Asks how a limit was chosen\./);
  assert.ok(!existsSync(join(e.home, 'advisors', 'acme')) && !existsSync(join(e.home, 'writers', 'acme')));
});

test('a rename that commits while a start is under way stops the start, which works when run again, in the new name\'s lane; a start recorded first stops the rename', { skip: noBwrap }, async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [{ match: 'You are the author', do: [] }] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'lanes.enabled', 'on');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  e.cb('plan', task, '--template', 'fakepair');
  t.after(() => onPausePoint(null));
  const rename = (from: string, to: string) => spawnSync(join(ROOT, 'bin', 'callboard'), ['workspace', 'rename', from, to], { cwd: e.repo, env: e.env, encoding: 'utf8' });
  let r: ReturnType<typeof rename> | null = null;
  onPausePoint((p) => {
    if (p !== 'launch-prepared' || r) return;
    r = rename('acme', 'globex');
  });
  const crossed = e.cbRaw({}, 'start', task, '--role', 'author').out;
  onPausePoint(null);
  assert.equal(r!.status, 0, r!.stderr);
  assert.match(crossed, /refused: workspace acme was renamed to globex while this started, so nothing was started\. Run it again: callboard start demo\.1 --role author/);
  assert.deepEqual(launches(e, `${task}.author`), []);
  assert.deepEqual(e.sessions(), []);
  for (const d of ['spool', 'status', 'lanes']) assert.ok(!existsSync(join(e.home, d, 'acme')), `${d}/acme`);

  e.cb('start', task, '--role', 'author');
  const [l] = rows<{ temp_dir: string }>(e, 'SELECT temp_dir FROM launches');
  assert.match(l!.temp_dir, /\/lanes\/globex\//);
  // The other order: the launch is recorded, and its session may not have come up yet.
  const late = rename('globex', 'initech');
  assert.notEqual(late.status, 0);
  assert.match(late.stderr, /demo\.1\.author \(L1, (starting|running)\): callboard park demo\.1/);
  await e.tickUntil('the author up in its lane', () => confirmed(e, `${task}.author`));
  assert.ok(existsSync(join(e.home, 'spool', 'globex')));
});

test('between a start\'s record and its session, neither a rename nor a pass takes the launch for dead', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [{ match: 'You are the author', do: [] }] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  t.after(() => onPausePoint(null));
  const cb = (...args: string[]) => spawnSync(join(ROOT, 'bin', 'callboard'), args, { cwd: e.repo, env: e.env, encoding: 'utf8' });
  let pass: ReturnType<typeof cb> | null = null;
  let rename: ReturnType<typeof cb> | null = null;
  let between: string | undefined;
  onPausePoint((p) => {
    if (p !== 'launch-recorded' || pass) return;
    pass = cb('tick');
    between = launches(e, `${task}.author`).at(-1)?.status;
    rename = cb('workspace', 'rename', 'acme', 'globex');
  });
  const out = e.cb('start', task, '--role', 'author');
  onPausePoint(null);
  assert.equal(pass!.status, 0, pass!.stderr);
  assert.equal(between, 'requested', 'the pass leaves it to the start');
  assert.notEqual(rename!.status, 0, rename!.stdout);
  assert.match(rename!.stderr, /demo\.1\.author \(L1, starting\): callboard park demo\.1/);
  assert.match(out, /started /);
  assert.match(e.cb('workspace', 'list'), /^acme:/m);
  await e.tickUntil('the author up', () => confirmed(e, `${task}.author`));
  assert.equal(launches(e, `${task}.author`).length, 1);
});

test('the writer takes no input while its folder has still to move, and takes it once it has', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme');
  writeFileSync(join(prof, 'writer.script.json'), JSON.stringify([{ match: "the developer's request, in their words", do: [{ cb: ['writer', 'close', '{input}', '--because', 'No doc says otherwise.'] }] }]));
  basicInitiative(e, { profileDir: prof });
  for (const [k, v] of [['writer.harness', 'fake'], ['advisor', 'off'], ['writer', 'on']] as const) e.cb('pref', 'set', '--workspace', 'acme', k, v);
  // One input done first, so the writer has its folder.
  e.cb('writer', 'ask', '--workspace', 'acme', 'Say how to start the watcher.');
  const input = (id: number) => rows<{ status: string }>(e, 'SELECT status FROM writer_inputs WHERE id = ?', id)[0]?.status;
  await e.tickUntil('the first input done, and its session ended', () => input(1) === 'closed' && e.sessions().length === 0);
  writeFileSync(join(e.home, 'writers', 'acme', 'kept.md'), 'kept\n');
  e.cb('writer', 'ask', '--workspace', 'acme', 'Say how to stop the watcher.');
  assert.equal(e.cbRaw({ CALLBOARD_CRASH_AT: 'rename-after-commit' }, 'workspace', 'rename', 'acme', 'globex').status, 70);
  const to = join(e.home, 'writers', 'globex');
  mkdirSync(to);
  writeFileSync(join(to, 'mine.md'), 'in the way\n');
  const before = rows(e, 'SELECT id FROM launches').length;
  const waiting = JSON.stringify(rows(e, 'SELECT * FROM writer_inputs WHERE id = 2'));
  e.cb('tick');
  e.cb('tick');
  assert.equal(JSON.stringify(rows(e, 'SELECT * FROM writer_inputs WHERE id = 2')), waiting, 'the input waits as it did');
  assert.equal(input(2), 'waiting');
  assert.equal(rows(e, 'SELECT id FROM launches').length, before);
  assert.deepEqual(readdirSync(to), ['mine.md']);
  rmSync(join(to, 'mine.md'));
  await e.tickUntil('the second input taken and done', () => input(2) === 'closed');
  assert.ok(existsSync(join(to, 'kept.md')) && !existsSync(join(e.home, 'writers', 'acme')));
});
