// Which repository a folder is (src/repository.ts), without the CLI: the
// address in each form of URL, what keeps two repositories on another host
// apart, and what the folder table and the policies' dates do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { addressOf, asksSsh, parseRemote, parseSshHost, type SshHost } from '../src/core/repository.ts';
import { changes, clearChanges, median, monthsOn, revisitDate } from '../src/core/policy.ts';
import { openDb } from '../src/db.ts';
import { setPref, prefsFor } from '../src/prefs.ts';
import { addressAt, confirmFolder, placeOf, recordFolder } from '../src/repository.ts';
import { execFileSync } from '../src/spawn.ts';
import { tempDir } from './helpers.ts';

const address = (url: string, ssh: SshHost | null = null) => {
  const r = parseRemote(url);
  return r && addressOf(r, ssh);
};

test('every form of a GitHub URL is one address', () => {
  for (const url of [
    'https://github.com/Acme/Demo.git', 'https://github.com/acme/demo/', 'http://github.com/acme/demo', 'https://user:token@github.com/acme/demo.git', 'https://www.github.com/acme/demo',
    'git@github.com:acme/demo.git', 'github.com:acme/demo', 'git@github.com:/acme/demo.git', 'ssh://git@github.com/acme/demo.git', 'ssh://git@github.com:22/acme/demo',
    'ssh://git@ssh.github.com:443/acme/demo.git', 'git+ssh://git@github.com/acme/demo', 'git://github.com/acme/demo.git',
  ]) assert.equal(address(url), 'github.com/acme/demo', url);
  // An alias in ssh's settings: what ssh -G says it stands for.
  const work = parseSshHost('user git\nhostname github.com\nport 22\nidentityfile ~/.ssh/work\n');
  assert.ok(asksSsh(parseRemote('git@work:acme/demo.git')!));
  assert.equal(address('git@work:acme/demo.git', work), 'github.com/acme/demo');
  assert.ok(!asksSsh(parseRemote('git@github.com:acme/demo.git')!));
  assert.ok(!asksSsh(parseRemote('https://forge.example/acme/demo')!));
  for (const url of ['/srv/demo.git', '../demo', 'file:///srv/demo.git', '', 'https://github.com/acme']) assert.equal(address(url), null, url);
});

test('on another host, a port, the case of a path, and an SSH user each keep two repositories apart', () => {
  const base = address('ssh://git@forge.example/team/x.git');
  assert.equal(base, 'forge.example/team/x');
  for (const same of ['git@forge.example:team/x', 'ssh://git@FORGE.example:22/team/x', 'https://forge.example/team/x.git', 'https://forge.example:443/team/x', 'https://token@forge.example/team/x']) assert.equal(address(same), base, same);
  assert.equal(address('ssh://git@forge.example:2222/team/x'), 'forge.example:2222/team/x');
  assert.equal(address('ssh://git@forge.example:2223/team/x'), 'forge.example:2223/team/x');
  assert.equal(address('ssh://git@forge.example/team/X'), 'forge.example/team/X');
  assert.equal(address('ssh://ann@forge.example/team/x'), 'ann@forge.example/team/x');
  // Relative to ann's home, not to the root.
  assert.equal(address('ann@forge.example:team/x'), 'ann@forge.example/~/team/x');
  assert.equal(address('ssh://ann@forge.example/~/team/x'), 'ann@forge.example/~/team/x');
  // A port and a user that only ssh's settings give.
  assert.equal(address('forge.example:team/x', { host: 'forge.example', port: 2222, user: 'git' }), 'forge.example:2222/team/x');
  assert.ok(!address('https://ann:secret@forge.example/team/x')!.includes('secret'));
});

function repoAt(dir: string, origin: string | null): string {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
  return dir;
}

test('a folder keeps the address it was recorded with until it is confirmed; one that is gone is what it was', (t) => {
  const dir = tempDir(t);
  const db = openDb(':memory:');
  db.exec("INSERT INTO clients (name) VALUES ('acme')");
  const a = repoAt(join(dir, 'a'), 'https://github.com/acme/a');
  recordFolder(db, 'acme', a);
  assert.deepEqual(placeOf(db, 'acme', a), { scope: 'github.com/acme/a', held: null });
  const move = (url: string) => execFileSync('git', ['-C', a, 'remote', 'set-url', 'origin', url]);
  move('https://github.com/acme/longer-name');
  const held = { scope: 'github.com/acme/longer-name', held: { was: 'github.com/acme/a', is: 'github.com/acme/longer-name' } };
  assert.deepEqual(placeOf(db, 'acme', a), held);
  recordFolder(db, 'acme', a);
  assert.deepEqual(placeOf(db, 'acme', a), held, 'recording never confirms');
  assert.equal(placeOf(db, 'other', a).held, null, "another workspace's record is its own");
  assert.deepEqual(confirmFolder(db, 'acme', a), held.held);
  assert.equal(placeOf(db, 'acme', a).held, null);
  execFileSync('git', ['-C', a, 'remote', 'remove', 'origin']);
  assert.deepEqual(placeOf(db, 'acme', a), { scope: a, held: { was: 'github.com/acme/longer-name', is: null } });
  rmSync(a, { recursive: true });
  assert.ok(!existsSync(a));
  assert.deepEqual(placeOf(db, 'acme', a), { scope: 'github.com/acme/longer-name', held: null });
  db.close();
});

test('preferences set before a folder had an origin do not mix with those its first address has already', (t) => {
  const dir = tempDir(t);
  const db = openDb(':memory:');
  db.exec("INSERT INTO clients (name) VALUES ('acme')");
  const value = (path: string, key: string) => prefsFor(db, { client: 'acme', repo: path }).find((e) => e.key === key)!.value;
  const known = repoAt(join(dir, 'known'), 'https://github.com/acme/a');
  setPref(db, { layer: 'repo', scope: known, client: 'acme' }, 'pr.draft-at-convergence', 'on');
  const local = repoAt(join(dir, 'local'), null);
  setPref(db, { layer: 'repo', scope: local, client: 'acme' }, 'pr.draft-at-convergence', 'off');
  setPref(db, { layer: 'repo', scope: known, client: 'acme' }, 'pr.footer', 'Remote');
  setPref(db, { layer: 'repo', scope: local, client: 'acme' }, 'pr.footer', 'Local');
  execFileSync('git', ['-C', local, 'remote', 'add', 'origin', 'git@github.com:acme/a.git']);
  recordFolder(db, 'acme', local);
  assert.equal(value(local, 'pr.draft-at-convergence'), 'off', 'its off does not become the on');
  assert.equal(value(local, 'pr.footer'), 'Local', 'its own values apply until you confirm');
  assert.equal(value(known, 'pr.draft-at-convergence'), 'on');
  confirmFolder(db, 'acme', local);
  assert.equal(value(local, 'pr.footer'), 'Remote');
  assert.equal(value(local, 'pr.draft-at-convergence'), 'on');
  db.close();
});

test('an address read afresh sees a change that the time and size of the config file do not show', (t) => {
  const a = repoAt(join(tempDir(t), 'a'), 'https://github.com/acme/a');
  assert.equal(addressAt(a), 'github.com/acme/a');
  // Set for every repository, so the folder's own file stays as it is.
  const had = process.env['GIT_CONFIG_COUNT'];
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.https://github.com/other/.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/acme/' });
  t.after(() => {
    if (had === undefined) delete process.env['GIT_CONFIG_COUNT'];
    else process.env['GIT_CONFIG_COUNT'] = had;
    delete process.env['GIT_CONFIG_KEY_0'];
    delete process.env['GIT_CONFIG_VALUE_0'];
  });
  assert.equal(addressAt(a), 'github.com/acme/a');
  assert.equal(addressAt(a, { fresh: true }), 'github.com/other/a');
});

test('when to look at a policy again: three calendar months, a date, a span, or never', () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
  assert.equal(monthsOn(at(2026, 11, 30), 3), at(2027, 2, 28));
  assert.equal(monthsOn(at(2026, 12, 29), 3), at(2027, 3, 29));
  const from = at(2026, 12, 29);
  assert.equal(revisitDate(undefined, from), new Date(at(2027, 3, 29)).toISOString());
  assert.equal(revisitDate('6m', from), new Date(at(2027, 6, 29)).toISOString());
  assert.equal(revisitDate('2w', from), new Date(from + 14 * 24 * 3600_000).toISOString());
  assert.equal(revisitDate('2027-01-31', from), new Date(at(2027, 1, 31, 0)).toISOString());
  assert.equal(revisitDate(' none ', from), null);
  for (const bad of ['2027-02-30', '2026-12-29', '2020-01-01', '0d', 'soon', '', '3y']) assert.throws(() => revisitDate(bad, from), /--revisit is a date after today/, bad);
});

test('a clear change is public to private, or cores or memory at least doubled or halved; times never are', () => {
  const G = 1024 ** 3;
  const was = { cores: 8, memory: 32 * G, visibility: 'public', ci: 300_000, check: 600_000 };
  assert.deepEqual(clearChanges(was, { ...was, cores: 15, memory: 63 * G, ci: 3_000_000, check: 1000 }), []);
  assert.deepEqual(clearChanges(was, { ...was, cores: 16 }), ['this machine had 8 cores then, 16 now']);
  assert.deepEqual(clearChanges(was, { ...was, memory: 16 * G }), ['this machine had 32 GiB of memory then, 16 GiB now']);
  assert.deepEqual(clearChanges(was, { ...was, visibility: 'internal' }), ['the repository was public then, internal now']);
  assert.deepEqual(clearChanges({ ...was, visibility: 'private' }, { ...was, visibility: 'internal' }), []);
  assert.deepEqual(clearChanges({}, was), [], 'what was not known then has not changed');
  assert.deepEqual(changes(was, { ...was, cores: 12, ci: 600_000 }), ['this machine had 8 cores then, 12 now', 'CI took about 5m 00s then, 10m 00s now']);
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});
