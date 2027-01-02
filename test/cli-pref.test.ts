// Preferences through the CLI: a repository's follow its origin's address
// into a moved folder or a second clone, belong to one workspace, and stop
// when a folder's origin changes; a policy's reason, its date to look at it
// again, and what Callboard knows of the repository, which no session reads.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { NEEDS_REASON } from '../src/core/prefs.ts';
import { openDb } from '../src/db.ts';
import { ciChoice, ciDecides, draftAtConvergence } from '../src/prefs.ts';
import { q } from '../src/store.ts';
import { advance, basicInitiative, fakeGh, rows, seededPair, setup, type Env } from './helpers.ts';

const DAY = 24 * 3600 * 1000;
const DRAFTS = 'pr.draft-at-convergence';

/** The value and source pref show gives a key. */
function shown(text: string, key: string): string {
  return new RegExp(`^  ${key.replaceAll('.', '\\.')} +(.*)$`, 'm').exec(text)?.[1] ?? '(no line)';
}

/** For one test, a key that needs a reason, on any layer but global: the one that ships as one, check.full, is a repository's only. */
function policy(t: TestContext, key: string): string {
  NEEDS_REASON.add(key);
  t.after(() => NEEDS_REASON.delete(key));
  return key;
}

const clone = (e: Env, name: string, origin: string) => {
  const dir = join(e.dir, name);
  execFileSync('git', ['clone', '-q', e.repo, dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'remote', 'set-url', 'origin', origin]);
  return dir;
};

test("a repository's preferences follow it into a moved folder and a second clone, whatever form its URL takes", (t) => {
  const e = setup(t);
  fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'From the repository');
  const second = clone(e, 'second', 'git@github.com:Acme/Demo.git');
  assert.equal(shown(e.cb('pref', 'show', '--repo', second), 'pr.footer'), 'From the repository  (repo github.com/acme/demo)');
  const fork = clone(e, 'fork', 'https://github.com/someone/demo');
  assert.equal(shown(e.cb('pref', 'show', '--repo', fork), 'pr.footer'), '-');
  const moved = join(e.dir, 'moved');
  renameSync(second, moved);
  assert.equal(shown(e.cb('pref', 'show', '--repo', moved), 'pr.footer'), 'From the repository  (repo github.com/acme/demo)');
});

test('a folder with no origin is its own repository, and keeps its preferences when it gains one', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'Local');
  assert.equal(shown(e.cb('pref', 'show', '--repo', e.repo), 'pr.footer'), `Local  (repo ${e.repo})`);
  e.git('remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), 'pr.footer'), /^Local /, 'before anything records the address');
  e.cb('tick');
  assert.equal(shown(e.cb('pref', 'show', '--for', 'demo.1'), 'pr.footer'), 'Local  (repo github.com/acme/demo)');
  const second = clone(e, 'second', 'https://github.com/acme/demo');
  assert.match(shown(e.cb('pref', 'show', '--repo', second), 'pr.footer'), /^Local /);
});

test('two workspaces that use one repository each have their own preferences there', (t) => {
  const e = setup(t);
  fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'Of acme');
  basicInitiative(e, { id: 'other', client: 'globex', profileDir: e.profile('globex') });
  const which = e.cbRaw({}, 'pref', 'set', '--repo', e.repo, 'pr.footer', 'Of nobody');
  assert.notEqual(which.status, 0);
  assert.match(which.out, /acme and globex both use .*: say whose preference this is with --workspace/);
  assert.equal(shown(e.cb('pref', 'show', '--for', 'other.1'), 'pr.footer'), '-');
  e.cb('pref', 'set', '--workspace', 'globex', '--repo', e.repo, 'pr.footer', 'Of globex');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), 'pr.footer'), /^Of acme /);
  assert.match(shown(e.cb('pref', 'show', '--for', 'other.1'), 'pr.footer'), /^Of globex /);
  e.cb('pref', 'unset', '--workspace', 'globex', '--repo', e.repo, 'pr.footer');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), 'pr.footer'), /^Of acme /);
  assert.equal(shown(e.cb('pref', 'show', '--for', 'other.1'), 'pr.footer'), '-');
});

test("a folder whose origin changed leaves the old repository's preferences, and is allowed nothing until you confirm it or set one", (t) => {
  const e = setup(t);
  fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  e.cb('pref', 'set', '--workspace', 'acme', 'push.policy', 'allowed');
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'Old');
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  const held = e.cb('pref', 'show', '--for', 'demo.1');
  assert.equal(shown(held, 'pr.footer'), '-', "the old repository's stop applying");
  assert.match(shown(held, DRAFTS), /^off +\(held: /, 'the old off does not become the workspace\'s on');
  assert.match(shown(held, 'push.policy'), /^ask +\(held: /);
  assert.match(held, /origin was github\.com\/acme\/demo and is now github\.com\/acme\/other.*callboard pref confirm --workspace acme --repo /);
  e.cb('tick');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), DRAFTS), /^off +\(held: /, 'a pass does not confirm it');
  e.cb('pref', 'confirm', '--repo', e.repo);
  assert.equal(shown(e.cb('pref', 'show', '--for', 'demo.1'), DRAFTS), 'on  (workspace acme)');
  // Back at the old address, that is the change now; setting a preference says it is meant.
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/demo.git');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), 'push.policy'), /^ask +\(held: /);
  e.cb('pref', 'set', '--repo', e.repo, 'skills.prose', 'technical-prose');
  const back = e.cb('pref', 'show', '--for', 'demo.1');
  assert.match(shown(back, 'pr.footer'), /^Old /);
  assert.match(shown(back, 'push.policy'), /^allowed /);
});

test('--because keeps why a value was chosen; another value drops it, and a session does not read it', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  seededPair(e, task);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'One', '--because', 'WHY-ONE');
  assert.match(e.cb('pref', 'show', '--for', task), /because: WHY-ONE \(set \d{4}-\d\d-\d\d\)/);
  const session = { CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task };
  const seen = e.cbRaw(session, 'pref', 'show', '--for', task);
  assert.equal(seen.status, 0, seen.out);
  assert.match(seen.out, /a reason is recorded; only the developer sees it/);
  assert.doesNotMatch(seen.out, /WHY-ONE/);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE detail LIKE '%WHY-ONE%'").length, 0);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'One');
  assert.match(e.cb('pref', 'show', '--for', task), /WHY-ONE/, 'the same value keeps its reason');
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'Two');
  assert.doesNotMatch(e.cb('pref', 'show', '--for', task), /because:/);
});

test('a key that needs a reason is refused without one, or globally, and no other key takes a date', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const other = e.cbRaw({}, 'pref', 'set', '--repo', e.repo, 'pr.footer', 'x', '--revisit', '30d');
  assert.match(other.out, /pr\.footer is no policy to look at again/);
  policy(t, 'review.max-rounds');
  assert.match(e.cbRaw({}, 'pref', 'set', 'review.max-rounds', '5', '--because', 'x').out, /cannot be set globally/);
  assert.match(e.cbRaw({}, 'pref', 'set', '--repo', e.repo, 'review.max-rounds', '5').out, /needs a reason: .*--because/);
  assert.match(e.cbRaw({}, 'pref', 'set', '--repo', e.repo, 'review.max-rounds', '5', '--because', 'x', '--revisit', 'soon').out, /--revisit is a date/);
  assert.equal(rows(e, 'SELECT 1 FROM prefs').filter(Boolean).length, rows(e, "SELECT 1 FROM prefs WHERE key != 'review.max-rounds'").length);
});

test('a policy comes up once in attention after three months, quietly, and keep, never, and unset clear it', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  seededPair(e, task);
  const key = policy(t, 'review.max-rounds');
  const item = () => /\[policy\][^]*?\n   →.*/.exec(e.cb('attention'))?.[0] ?? null;
  e.cb('pref', 'set', '--repo', e.repo, key, '5', '--because', 'WHY-FIVE');
  assert.equal(item(), null);
  advance(e, 85 * DAY);
  assert.equal(item(), null);
  advance(e, 8 * DAY);
  const due = item()!;
  assert.match(due, /review\.max-rounds is 5 .*WHY-FIVE/);
  assert.match(due, /callboard pref keep --workspace acme --repo \S+ review\.max-rounds/);
  const session = e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task }, 'attention');
  assert.doesNotMatch(session.out, /WHY-FIVE/);
  e.cb('pref', 'keep', '--repo', e.repo, key);
  assert.equal(item(), null);
  assert.match(e.cb('pref', 'show', '--for', task), /because: WHY-FIVE/);
  advance(e, 93 * DAY);
  assert.ok(item(), 'due again three months after it was kept');
  e.cb('pref', 'keep', '--repo', e.repo, key, '--revisit', 'none');
  advance(e, 400 * DAY);
  assert.equal(item(), null, 'never again');
  e.cb('pref', 'set', '--repo', e.repo, key, '6', '--because', 'WHY-SIX', '--revisit', '2w');
  advance(e, 15 * DAY);
  assert.match(item()!, /WHY-SIX/);
  e.cb('pref', 'unset', '--repo', e.repo, key);
  assert.equal(item(), null);
});

test('a clear change brings a policy up early: twice the memory, or a repository made private; none that asks never', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const key = policy(t, 'review.max-rounds');
  const mem = (gib: number) => {
    writeFileSync(join(e.dir, 'meminfo'), `MemTotal: ${gib * 1024 * 1024} kB\nMemAvailable: ${gib * 1024 * 1024} kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n`);
    e.env['CALLBOARD_MEMINFO'] = join(e.dir, 'meminfo');
  };
  mem(32);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'x');
  e.cb('tick');
  e.cb('pref', 'set', '--repo', e.repo, key, '5', '--because', 'cheap CI');
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/);
  mem(48);
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/);
  mem(64);
  assert.match(e.cb('attention'), /\[policy\][^]*32 GiB of memory then, 64 GiB now/);
  e.cb('pref', 'keep', '--repo', e.repo, key);
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/);
  gh.visibility('PRIVATE');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/, 'read at most once a day');
  assert.equal(gh.calls().filter((c) => c.startsWith('repo view')).length, 1);
  advance(e, DAY + 60_000);
  e.cb('tick');
  e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('repo view')).length, 2);
  assert.match(e.cb('attention'), /\[policy\][^]*public then, private now/);
  e.cb('pref', 'keep', '--repo', e.repo, key, '--revisit', 'none');
  gh.visibility('PUBLIC');
  advance(e, 2 * DAY);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/);
});

test('pref show --repo says what Callboard knows of the repository, and how old each fact is', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const none = e.cb('pref', 'show', '--repo', e.repo);
  assert.match(none, /Visibility +not read yet/);
  assert.match(none, /CI +no passing run of its check recorded/);
  assert.match(none, /Local full check +no passing run recorded/);
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { check: 'true' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Add a check');
  const s = seededPair(e, task);
  const head = s.commit('a.md', 'a\n');
  execFileSync('git', ['-C', s.worktree, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/demo'], { env: { ...process.env, ...e.env } });
  gh.pr(5, { head, checks: 'passing', headRef: 'feat/demo', ci: { run: 90, jobs: [{ id: 901, name: 'check', result: 'passed' }] } });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('check', '--task', task);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.footer', 'x');
  e.cb('tick');
  const known = e.cb('pref', 'show', '--repo', e.repo);
  assert.match(known, /Visibility +public \(read .* ago\)/);
  assert.match(known, /CI +about \S+.* \(1 passing run, .*ago\)/);
  assert.match(known, /Local full check +about \S+.*, with any wait for room \(1 passing run, .*ago\)/);
});

test("a policy's commands name a folder that is still its repository, and pref keep never keeps another's", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const key = policy(t, 'review.max-rounds');
  const action = () => /\[policy\][^]*?\n   →(.*)/.exec(e.cb('attention'))![1]!;
  const a = clone(e, 'a', 'https://github.com/acme/demo');
  const b = clone(e, 'b', 'https://github.com/acme/demo');
  for (const dir of [a, b]) e.cb('pref', 'set', '--workspace', 'acme', '--repo', dir, 'pr.footer', 'x');
  e.cb('pref', 'set', '--repo', a, key, '5', '--because', 'cheap CI');
  const other = clone(e, 'other', 'https://github.com/acme/other');
  e.cb('pref', 'set', '--workspace', 'acme', '--repo', other, key, '7', '--because', 'dear CI', '--revisit', 'none');
  advance(e, 93 * DAY);
  execFileSync('git', ['-C', a, 'remote', 'set-url', 'origin', 'https://github.com/acme/other']);
  assert.ok(action().includes(`--repo ${b} `), 'the clone that still is it');
  const kept = e.cbRaw({}, 'pref', 'keep', '--workspace', 'acme', '--repo', a, key);
  assert.notEqual(kept.status, 0);
  assert.match(kept.out, /callboard pref confirm/);
  assert.match(e.cb('pref', 'show', '--repo', other), /not to be asked about again/, "the other repository's is as it was");
  rmSync(b, { recursive: true });
  const none = action();
  assert.match(none, /--repo <a clone of github\.com\/acme\/demo>/);
  assert.ok(!none.includes(a) && !none.includes(b), none);
  const back = clone(e, 'back', 'git@github.com:acme/demo.git');
  e.cb('pref', 'keep', '--workspace', 'acme', '--repo', back, key);
  assert.doesNotMatch(e.cb('attention'), /\[policy\]/);
});

test('past CI and check runs stay with the repository they ran on when the folder becomes another', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { check: 'true' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Add a check');
  const s = seededPair(e, task);
  const head = s.commit('a.md', 'a\n');
  execFileSync('git', ['-C', s.worktree, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/demo'], { env: { ...process.env, ...e.env } });
  gh.pr(5, { head, checks: 'passing', headRef: 'feat/demo', ci: { run: 90, jobs: [{ id: 901, name: 'check', result: 'passed' }] } });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('check', '--task', task);
  e.cb('tick');
  const old = clone(e, 'old', 'https://github.com/acme/demo');
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/other');
  advance(e, 60_000);
  e.cb('pref', 'confirm', '--repo', e.repo);
  const now = e.cb('pref', 'show', '--repo', e.repo);
  assert.match(now, /CI +no passing run of its check recorded/);
  assert.match(now, /Local full check +no passing run recorded/);
  assert.match(e.cb('pref', 'show', '--workspace', 'acme', '--repo', old), /CI +about \S+.* \(1 passing run/);
});

test('dates are the days of your own time zone, as you gave them', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const key = policy(t, 'review.max-rounds');
  for (const zone of ['Asia/Tokyo', 'America/Los_Angeles']) {
    e.env['TZ'] = zone;
    e.cb('pref', 'set', '--repo', e.repo, key, '5', '--because', 'cheap CI', '--revisit', '2031-01-15');
    assert.match(e.cb('pref', 'show', '--repo', e.repo), /to look at again 2031-01-15/, zone);
    assert.match(e.cb('pref', 'keep', '--repo', e.repo, key, '--revisit', '2031-02-15'), /again on 2031-02-15/, zone);
    assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'pref-kept' AND detail LIKE '%on 2031-02-15%'").length, zone === 'Asia/Tokyo' ? 1 : 2, zone);
  }
});

test('a folder whose first origin has preferences already stays held until you confirm it, though either side loses its last one', (t) => {
  for (const [side, tickFirst] of [['repository', true], ['repository', false], ['folder', true], ['folder', false]] as const) {
    const e = setup(t);
    const task = basicInitiative(e, { profileDir: e.profile('acme') });
    const allowed = () => {
      const db = openDb(join(e.home, 'callboard.db'));
      try {
        return draftAtConvergence(db, q.task(db, task)!, { fresh: true }) !== null;
      } finally {
        db.close();
      }
    };
    const known = clone(e, 'known', 'https://github.com/acme/demo');
    // The permission is on the side that keeps its preferences.
    const [local, remote] = side === 'repository' ? [DRAFTS, 'pr.footer'] : ['pr.footer', DRAFTS];
    e.cb('pref', 'set', '--workspace', 'acme', '--repo', known, remote, remote === DRAFTS ? 'on' : 'x');
    e.cb('pref', 'set', '--repo', e.repo, local, local === DRAFTS ? 'on' : 'x');
    e.git('remote', 'add', 'origin', 'git@github.com:acme/demo.git');
    if (tickFirst) e.cb('tick');
    if (side === 'repository') e.cb('pref', 'unset', '--workspace', 'acme', '--repo', known, remote);
    else e.cb('pref', 'unset', '--repo', e.repo, local);
    const what = `${side}, ${tickFirst ? 'after' : 'before'} a pass`;
    for (let i = 0; i < 2; i++) {
      assert.equal(allowed(), false, what);
      e.cb('tick');
    }
    assert.equal(allowed(), false, what);
    assert.match(e.cb('pref', 'show', '--repo', e.repo), /callboard pref confirm/, what);
    assert.equal(shown(e.cb('pref', 'show', '--workspace', 'acme', '--repo', known), DRAFTS).startsWith('on'), side === 'folder', what);
    e.cb('pref', 'confirm', '--repo', e.repo);
    assert.equal(allowed(), side === 'folder', what);
  }
});

test("a policy's commands go by origin as it is, not as it was last read", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const key = policy(t, 'review.max-rounds');
  const a = clone(e, 'a', 'https://github.com/acme/demo');
  e.cb('pref', 'set', '--workspace', 'acme', '--repo', a, key, '5', '--because', 'cheap CI');
  // A path on this machine is no address, so this one is its folder.
  e.git('remote', 'add', 'origin', '/nowhere/demo');
  e.cb('pref', 'set', '--repo', e.repo, key, '6', '--because', 'cheap CI');
  e.cb('pref', 'set', '--workspace', 'acme', '--repo', clone(e, 'c', 'https://github.com/acme/other'), 'pr.footer', 'x');
  advance(e, 93 * DAY);
  const before = e.cb('attention');
  assert.ok(before.includes(`--repo ${a} `) && before.includes(`--repo ${e.repo} `), before);
  // For every repository of this user, so neither folder's own config file changes: another address for one, a first one for the other.
  Object.assign(e.env, {
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'url.https://github.com/acme/other.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/acme/demo',
    GIT_CONFIG_KEY_1: 'url.https://github.com/acme/other.insteadOf', GIT_CONFIG_VALUE_1: '/nowhere/demo',
  });
  const after = e.cb('attention');
  assert.match(after, /<a clone of github\.com\/acme\/demo>/);
  assert.ok(!after.includes(`--repo ${a} `) && !after.includes(`--repo ${e.repo} `), after);
});

test("a policy's commands go by what ssh's settings make of origin's host now", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const key = policy(t, 'review.max-rounds');
  const bin = join(e.dir, 'fake-ssh');
  mkdirSync(bin);
  const work = (host: string) => writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf 'user git\\nhostname ${host}\\nport 22\\n'\n`, { mode: 0o755 });
  work('one.example');
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? process.env['PATH']}`;
  const a = clone(e, 'a', 'git@work:acme/a.git');
  e.cb('pref', 'set', '--workspace', 'acme', '--repo', a, key, '5', '--because', 'cheap CI');
  advance(e, 93 * DAY);
  assert.ok(e.cb('attention').includes(`--repo ${a} `));
  assert.match(e.cb('pref', 'show', '--workspace', 'acme', '--repo', a), /for repo one\.example\/acme\/a /);
  work('two.example');
  const after = e.cb('attention');
  assert.match(after, /<a clone of one\.example\/acme\/a>/);
  assert.ok(!after.includes(`--repo ${a} `), after);
});

const FULL = 'check.full';
const GUIDE = /docs\/guide\/checks\.md, "Choose where the full check runs"/;

/** What decides the task's full check, read as its callers read it. */
function choice(e: Env, task = 'demo.1') {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    const row = q.task(db, task)!;
    return { decides: ciDecides(db, row), choice: ciChoice(db, row) };
  } finally {
    db.close();
  }
}

test('check.full is one repository\'s choice, with a reason, and only where a draft PR opens at convergence', (t) => {
  const e = setup(t);
  fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme'), delivery: 'on' });
  e.cb('tick');
  assert.match(shown(e.cb('pref', 'show', '--for', 'demo.1'), FULL), /^local +\(default\)$/);
  for (const layer of [[], ['--workspace', 'acme'], ['--initiative', 'demo']]) {
    const r = e.cbRaw({}, 'pref', 'set', ...layer, FULL, 'ci', '--because', 'x');
    assert.notEqual(r.status, 0);
    assert.match(r.out, /check\.full is set only on a repo layer: /);
  }
  assert.match(e.cbRaw({}, 'pref', 'set', '--repo', e.repo, FULL, 'github', '--because', 'x').out, /check\.full is local or ci, not "github"/);
  assert.match(e.cbRaw({}, 'pref', 'set', '--repo', e.repo, FULL, 'local').out, /check\.full needs a reason/);
  const off = e.cbRaw({}, 'pref', 'set', '--repo', e.repo, FULL, 'ci', '--because', 'free runners');
  assert.notEqual(off.status, 0);
  assert.match(off.out, /CI would first run after you approve a PR body: turn on drafts at convergence first, callboard pref set --workspace acme --repo \S+ pr\.draft-at-convergence on/);
  assert.equal(choice(e).decides, false);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'on');
  assert.match(e.cb('pref', 'set', '--repo', e.repo, FULL, 'ci', '--because', 'free runners'), GUIDE);
  assert.equal(choice(e).decides, true);
  assert.match(e.cb('pref', 'show', '--for', 'demo.1'), GUIDE);
});

test('turning drafts off, or an origin that changed, brings back the local full check, and says why; the reason stays the developer\'s', (t) => {
  const e = setup(t);
  fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme'), delivery: 'on' });
  e.cb('tick');
  assert.deepEqual(choice(e), { decides: false, choice: { kind: 'local' } });
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  e.cb('pref', 'set', '--repo', e.repo, FULL, 'ci', '--because', 'the runners cost nothing');
  const on = choice(e);
  assert.equal(on.decides, true);
  assert.deepEqual({ ...on.choice, since: '' }, { kind: 'ci', from: 'repo github.com/acme/demo', since: '' });
  assert.doesNotMatch(JSON.stringify(on), /cost nothing/);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  const off = choice(e);
  assert.equal(off.decides, false);
  assert.match((off.choice as { why: string }).why, /pr\.draft-at-convergence is off/);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'on');
  assert.equal(choice(e).decides, true);
  e.git('remote', 'set-url', 'origin', 'https://github.com/someone/else.git');
  assert.equal(choice(e).decides, false, 'another repository was not asked about');
});

test('the developer reads, extends, and shortens a list of private names without typing it again, and no session or scoped view shows one', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const names = (where: string) => rows<{ value: string }>(e, "SELECT value FROM prefs WHERE key = 'privacy.names' AND scope = ?", where)[0]?.value.split('\n');
  const acme = ['--workspace', 'acme', 'privacy.names'];
  e.cb('pref', 'set', ...acme, 'Zanzibar, Atlantis');
  const said = [e.cb('pref', 'add', ...acme, 'Lemuria, zanzibar')];
  assert.match(said[0]!, /privacy\.names on workspace acme: 1 name added; 1 was on it already; it holds 3 names/);
  assert.deepEqual(names('acme'), ['Zanzibar', 'Atlantis', 'Lemuria']);
  // Names with a space are one name; the global list begins with its first.
  e.cb('pref', 'add', 'privacy.names', 'New', 'Thule');
  assert.deepEqual(names(''), ['New Thule']);
  // Whatever its case, as the check finds it.
  said.push(e.cb('pref', 'remove', ...acme, 'ATLANTIS'));
  assert.match(said[1]!, /privacy\.names on workspace acme: 1 name removed; it holds 2 names/);
  assert.deepEqual(names('acme'), ['Zanzibar', 'Lemuria']);
  // One that is not there changes nothing: a slip of the pen would leave the name in force.
  const slip = e.cbRaw({}, 'pref', 'remove', ...acme, 'Zanzibar, Atlantic');
  assert.notEqual(slip.status, 0);
  assert.match(slip.out, /1 of these 2 names is not on the list of workspace acme, so nothing changed/);
  assert.deepEqual(names('acme'), ['Zanzibar', 'Lemuria']);
  // A whole new list says what it dropped.
  said.push(e.cb('pref', 'set', ...acme, 'Zanzibar, Hyperborea'));
  assert.match(said[2]!, /1 name that was on it is not any more/);
  assert.doesNotMatch(e.cb('pref', 'set', ...acme, 'Hyperborea, Zanzibar, Mu'), /not any more/);

  // The developer's unscoped view has each list; nothing else has a name.
  const all = e.cb('pref', 'show');
  assert.match(all, /privacy\.names +New Thule  \(global\)/);
  assert.match(all, /privacy\.names of workspace acme: Hyperborea, Zanzibar, Mu\n/);
  const session = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' };
  for (const sub of ['add', 'remove']) assert.match(e.cbRaw(session, 'pref', sub, ...acme, 'Mu').out, /this is the developer's action/);
  const events = rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind LIKE 'pref-%'").map((x) => x.detail);
  assert.ok(events.length >= 6, 'each change is on record');
  for (const text of [...said, ...events, e.cb('pref', 'show', '--workspace', 'acme'), e.cb('pref', 'show', '--for', 'demo.1'), e.cbRaw(session, 'pref', 'show').out, e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'pref', 'show').out]) {
    assert.doesNotMatch(text, /Zanzibar|Atlant|Lemuria|Hyperborea|Thule|\bMu\b/i);
  }

  // The last one gone, there is no list.
  e.cb('pref', 'remove', 'privacy.names', 'New Thule');
  assert.equal(names(''), undefined);
  assert.match(e.cbRaw({}, 'pref', 'remove', 'privacy.names', 'New Thule').out, /no names are marked private on global/);
  assert.match(e.cbRaw({}, 'pref', 'add', 'notes', 'x').out, /pref add and pref remove are for privacy\.names/);
  assert.match(e.cbRaw({}, 'pref', 'add', '--initiative', 'demo', 'privacy.names', 'x y').out, /set only on a global or workspace layer/);
});
