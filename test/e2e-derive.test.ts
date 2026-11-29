// Derived tasks: work that moves to another repo goes to a new task with new
// sessions, started by Callboard only inside the initiative's scope.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

function mkRepo(e: Env, name: string, remote: string): string {
  const r = join(e.dir, name);
  mkdirSync(r);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: r, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 'T');
  writeFileSync(join(r, 'README.md'), 'lib\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', remote);
  return r;
}

interface D { id: number; status: string; reason: string | null; task_id: string | null }

test('a handoff to an in-scope repo starts a new task; outside the scope it waits for approval', () => {
  const e = setup();
  envs.push(e);
  e.git('remote', 'add', 'origin', 'git@github.com:Acme/main.git');
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'derive-template', 'fakepair');
  e.cb('assign', task, '--role', 'author', '--agent', 'me-author', '--harness', 'fake', '--profile', prof);
  const lib = mkRepo(e, 'lib', 'https://github.com/acme/lib.git');
  const tool = mkRepo(e, 'tool', 'https://github.com/elsewhere/tool.git');
  const note = join(e.dir, 'note.md');
  writeFileSync(note, 'Add the verdict flag to the upstream bridge.\n');
  const input = join(e.dir, 'design.md');
  writeFileSync(input, 'Format 3 adds --verdict.\n');
  const derive = (repo: string, branch: string, as = 'me-author') =>
    e.cb('derive', '--task', task, '--repo', repo, '--branch', branch, '--note-file', note, '--input', input, '--as', as);
  const dv = () => rows<D>(e, 'SELECT id, status, reason, task_id FROM derivations ORDER BY id');

  // The owner of the initiative repo is in scope from the start.
  assert.match(e.cb('initiative', 'scope', 'demo'), /github\.com\/acme\b/);

  // Shadow mode: in scope, but Callboard does not start anything.
  derive(lib, 'feat/lib');
  e.cb('tick');
  assert.equal(dv()[0]!.status, 'proposed');
  assert.match(dv()[0]!.reason!, /shadow mode/);
  assert.match(e.cb('attention'), /\[derive\][\s\S]*D1: me-author hands work off to branch feat\/lib in github\.com\/acme\/lib/);
  e.cb('derive', 'reject', 'D1');
  assert.equal(e.sessions().length, 0);

  // Delivery on: an in-scope handoff starts a derived task with both roles.
  e.cb('delivery', 'on', 'demo');
  derive(lib, 'feat/lib');
  e.cb('tick');
  const d2 = dv()[1]!;
  assert.equal(d2.status, 'started');
  assert.equal(d2.task_id, 'demo.2');
  const t2 = rows<{ derived_from: string; brief: string }>(e, "SELECT derived_from, brief FROM tasks WHERE id = 'demo.2'")[0]!;
  assert.equal(t2.derived_from, 'demo.1');
  assert.match(t2.brief, /continues work from Callboard task demo\.1/);
  assert.match(t2.brief, /Add the verdict flag to the upstream bridge\./);
  assert.match(t2.brief, /--- .*design\.md ---\nFormat 3 adds --verdict\./);
  assert.doesNotMatch(t2.brief, /Write the draft\./, 'the source task brief does not carry over');
  assert.equal(e.sessions().filter((s) => s.includes('demo-2')).length, 2);
  assert.match(e.cb('status'), /demo\.2 .*\(lib, branch feat\/lib.*derived from demo\.1\)/);

  // Outside the scope: waits; approval can widen the scope for next time.
  derive(tool, 'feat/tool');
  e.cb('tick');
  assert.match(dv()[2]!.reason!, /github\.com\/elsewhere\/tool is outside the scope of demo/);
  assert.match(e.cb('attention'), /derive accept D3; to also let the next one start by itself, add --add-scope owner \(github\.com\/elsewhere\)/);
  assert.match(e.cb('derive', 'accept', 'D3', '--add-scope', 'owner'), /D3 started as demo\.3/);
  assert.match(e.cb('initiative', 'scope', 'demo'), /github\.com\/elsewhere/);
  assert.equal(e.sessions().filter((s) => s.includes('demo-3')).length, 2);

  // A source task may start two derived tasks by itself; the third waits.
  derive(lib, 'feat/lib2');
  e.cb('tick');
  assert.match(dv()[3]!.reason!, /demo\.1 has already started 2 derived task\(s\) \(limit 2\)/);

  // Only the source task's author may hand off, and a branch becomes one task.
  derive(lib, 'feat/lib3', 'fake-author');
  derive(lib, 'feat/lib');
  e.cb('tick');
  const rejected = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);
  assert.ok(rejected.some((r) => /derive for demo\.1 must come from that task's author, not demo\.\d\.author/.test(r)), rejected.join('\n'));
  assert.ok(rejected.some((r) => /feat\/lib in .* is already task demo\.2/.test(r)), rejected.join('\n'));
  assert.equal(dv().length, 4);
});
