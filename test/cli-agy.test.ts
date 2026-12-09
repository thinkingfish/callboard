// agy (the Antigravity CLI) as a workspace's advisor, the parts that start no
// session: its hook command, the preferences that choose it, and what
// callboard lanes show says its lane binds. Its sessions, with the fake
// harness drawing agy's screens, are in test/e2e-agy.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from '../src/spawn.ts';
import { openDb } from '../src/db.ts';
import { agyLaneFor } from '../src/lanes.ts';
import { join } from 'node:path';
import { basicInitiative, setup, type Env } from './helpers.ts';

/** The hook entries in the spool, oldest first. */
function hooks(e: Env): Record<string, unknown>[] {
  const dir = join(e.home, 'spool');
  return readdirSync(dir).filter((n) => n.includes('-hook-')).sort().map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as Record<string, unknown>);
}

const common = {
  conversationId: 'c-1', rootConversationId: 'c-1', cwd: '/w', workspacePaths: ['/w', '/~callboard'], modelName: 'gemini-4-carbon-low',
  transcriptPath: '/home/u/.gemini/antigravity-cli/brain/c-1/.system_generated/logs/transcript_full.jsonl',
};

test("callboard hook agy reads agy's camelCase payloads, takes a turn's first model call as its prompt, and answers agy with an empty object", (t) => {
  const e = setup(t);
  const env = { CALLBOARD_LAUNCH: '5' };
  const send = (payload: Record<string, unknown>) => {
    const r = e.cbIn(JSON.stringify({ ...common, ...payload }), env, 'hook', 'agy', '--launch', '5');
    assert.equal(r.status, 0);
    // agy reads a hook's standard output as JSON; an empty object changes nothing.
    assert.equal(r.out.trim(), '{}');
  };
  send({ hookEventName: 'SessionStart', lastUserInput: '[callboard launch L5]\nbrief' });
  send({ hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: '[callboard handoff H3]\nDo it' });
  send({ hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: '[callboard handoff H3]\nDo it' });
  send({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command' }, lastUserInput: '[callboard handoff H3]\nDo it' });
  send({ hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: 'typed by hand' });
  send({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true, lastUserInput: 'typed by hand' });
  const got = hooks(e).map((h) => ({ event: h['event'], agy: h['agy_event'], session: h['session_id'], nonces: h['nonces'], typed: h['typed'] }));
  assert.deepEqual(got, [
    // SessionStart carries the first prompt too, but the prompt is the turn's first model call's.
    { event: 'SessionStart', agy: 'SessionStart', session: 'c-1', nonces: [], typed: false },
    { event: 'UserPromptSubmit', agy: 'PreInvocation', session: 'c-1', nonces: ['[callboard handoff H3]'], typed: false },
    { event: 'PreInvocation', agy: 'PreInvocation', session: 'c-1', nonces: [], typed: false },
    { event: 'PostToolUse', agy: 'PostToolUse', session: 'c-1', nonces: [], typed: false },
    { event: 'UserPromptSubmit', agy: 'PreInvocation', session: 'c-1', nonces: [], typed: true },
    { event: 'Stop', agy: 'Stop', session: 'c-1', nonces: [], typed: false },
  ]);
  assert.equal(hooks(e)[0]!['transcript_path'], common.transcriptPath);
  assert.ok(hooks(e).every((h) => h['harness'] === 'agy' && h['launch'] === '5'));
  assert.ok(!JSON.stringify(hooks(e)).includes('Do it'), 'no prompt text leaves the hook');
});

test('agy may be the advisor, and nothing else: not the writer, nor a template\'s role', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  assert.match(e.cb('pref', 'show', '--workspace', 'acme'), /advisor\.harness +agy  \(workspace acme\)/);
  const writer = e.cbRaw({}, 'pref', 'set', '--workspace', 'acme', 'writer.harness', 'agy');
  assert.notEqual(writer.status, 0);
  assert.match(writer.out, /writer\.harness is codex, claude, fake, not "agy"/);
  const tpl = e.cbRaw({}, 'template', 'set', 'gemini', '--author', 'agy', '--reviewer', 'codex');
  assert.notEqual(tpl.status, 0);
  assert.match(tpl.out, /agy serves only as a workspace's advisor \(advisor\.harness agy\); a template's roles run on claude, codex, or fake/);
  // The help says how to choose it, and what it runs under.
  const help = e.cbRaw({}, '--help').out.replace(/\s+/g, ' ');
  assert.match(help, /advisor\.harness codex\|claude\|fake\|agy \(default codex\)/);
  assert.match(help, /On agy, they run under ~\/\.gemini, agy's only profile, each in a lane of its own with agy's permission checks off, and none is kept on standby: callboard lanes show W says what that lane binds\./);
});

test("lanes show says what the lane of a workspace's advisor on agy binds: agy's profile and no other, the workspace read-only, its hooks, and the keyring through a proxy", (t) => {
  const e = setup(t);
  const fake = e.profile('acme');
  basicInitiative(e, { profileDir: fake });
  const gemini = join(e.dir, 'gemini');
  mkdirSync(gemini);
  e.env['CALLBOARD_AGY_PROFILE'] = gemini;
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  const before = e.cb('lanes', 'show', 'acme');
  assert.doesNotMatch(before, /advisor runs on agy/, 'nothing about agy until the advisor runs on it');

  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  const out = e.cb('lanes', 'show', 'acme');
  const [lane, agy] = out.split(/\n(?=  Its advisor runs on agy)/);
  assert.ok(agy, out);
  assert.match(lane!, /Workspace acme: lane off\./);
  assert.match(agy!, /^  Its advisor runs on agy \(advisor\.harness agy\), which always starts in a lane of its own, whether or not lanes\.enabled is on, with its permission checks off: the lane is its only boundary\. That lane binds \(mode, source\):/);
  const line = (path: string) => agy!.split('\n').find((l) => l.trimStart().startsWith(`${path} `));
  assert.match(line(gemini) ?? '', /\s rw {2}profile$/);
  assert.equal(line(fake), undefined, "the workspace's other profiles are left out");
  assert.match(line(e.repo) ?? '', /\s ro {2}repository$/);
  assert.match(line('/~callboard') ?? '', /\s ro {2}agy's hooks for the session \(from .*\/provided\)$/);
  assert.match(agy!, /\n {2}Keyring: agy reads its login from your keyring over D-Bus\. The lane reaches it through xdg-dbus-proxy, which passes the secret service \(org\.freedesktop\.secrets\) and nothing else; through it, agy can read every secret in your unlocked keyring\./);
  assert.match(agy!, /\n {2}Read-only: the workspace's repositories and worktrees, and their git metadata; it writes only its own checkout or directory and its cases\./);
});

test("agy installed as a file in ~/.local/bin: its lane binds that directory, never all of ~/.local, whose share/ holds other programs' data", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const home = join(e.dir, 'user');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  mkdirSync(join(home, '.local', 'share', 'keyrings'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'agy'), '#!/bin/sh\n', { mode: 0o755 });
  e.env['HOME'] = home;
  e.env['PATH'] = `${join(home, '.local', 'bin')}:${e.env['PATH'] ?? ''}`;
  e.env['CALLBOARD_AGY_PROFILE'] = join(e.dir, 'gemini');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  const agy = e.cb('lanes', 'show', 'acme').split(/\n(?=  Its advisor runs on agy)/)[1]!;
  const bound = agy.split('\n').map((l) => /^ {4}(\S+) /.exec(l)?.[1]).filter(Boolean);
  assert.ok(bound.includes(join(home, '.local', 'bin')), agy);
  assert.ok(!bound.includes(join(home, '.local')), agy);
});

test("the lane of an advisor on agy writes its checkout and none of the git metadata behind it, wherever that metadata lives", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.env['CALLBOARD_AGY_PROFILE'] = join(e.dir, 'gemini');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, stdio: 'pipe' });
  // The task's repository, and one whose git directory is kept apart from it (git init --separate-git-dir).
  const apart = join(e.dir, 'apart');
  mkdirSync(apart);
  git(e.dir, 'init', '-q', `--separate-git-dir=${join(e.dir, 'apart-meta.git')}`, apart);
  git(apart, 'commit', '-q', '--allow-empty', '-m', 'x');
  // A bind that may be missing (optional) is named as it is.
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  for (const repo of [e.repo, apart]) {
    const checkout = join(repo, '.callboard-worktrees', 'feat-x-advisor');
    git(repo, 'worktree', 'add', '-q', '--detach', checkout);
    const common = realpathSync(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: checkout, encoding: 'utf8' }).trim().replace(/^(?!\/)/, `${checkout}/`));
    const saved = { ...process.env };
    let writable: string[];
    try {
      Object.assign(process.env, e.env);
      const db = openDb(join(e.home, 'callboard.db'));
      writable = agyLaneFor(db, 'acme', { worktrees: [checkout], repos: [repo], session: 's' }).binds.filter((b) => b.mode === 'rw').map((b) => real(b.path));
      db.close();
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    const under = (root: string) => writable.filter((p) => p === root || p.startsWith(`${root}/`));
    assert.deepEqual(under(realpathSync(repo)), [realpathSync(checkout)], `${repo}: its checkout alone, not the PR bodies beside it`);
    assert.deepEqual(under(common), [], `${repo}: nothing of its git metadata (${common})`);
  }
});
