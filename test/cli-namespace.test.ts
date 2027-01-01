// Namespaced lanes, the checks that need no bubblewrap and start no session:
// the lanes.* preferences refuse what a lane must not see, plan shows a
// lane's harness flags, a signal or a derive from a lane's spool is held to
// its workspace, and a lane's status-line figures count only its own launches.
// What runs in bwrap, and every session in a lane, is in
// test/e2e-namespace.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bwrapStatus } from '../src/lanes.ts';
import { readStatus } from '../src/agents.ts';
import { AUTHOR_STD, REVIEWER_STD, ROOT, rows, setup, type Cleanup, type Env } from './helpers.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : false;

/** A repository with the review bridge, outside the test's own repo. */
function gitRepo(e: Env, name: string): string {
  const dir = join(e.dir, name);
  mkdirSync(dir);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', `${name}@example.invalid`);
  git('config', 'user.name', name);
  writeFileSync(join(dir, 'spec.md'), 'spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: dir, stdio: 'pipe' });
  return dir;
}

/** Two workspaces: iop (in the test's repo) and customer (in a repository of its own), with customer's lane on. */
function twoWorkspaces(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = gitRepo(e, 'customer-repo');
  const iopProfile = e.profile('iop');
  const custProfile = e.profile('customer', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  writeFileSync(join(iopProfile, 'iop-login.json'), 'IOP-PROFILE-SECRET\n');
  e.cb('workspace', 'set', 'iop', '--fake', iopProfile);
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--workspace', 'iop', '--name', 'Iop Work', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Work', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.enabled', 'on');
  // Each lane's scratch goes under the test's directory, not /var/tmp.
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  return { e, custRepo, custProfile, iopProfile };
}

test('lanes.scratch refuses a directory lanes see: a system directory, a repository, a shared path, or one holding your home', (t) => {
  const { e, custRepo } = twoWorkspaces(t);
  const refused = (dir: string, why: RegExp) => {
    const r = e.cbRaw({}, 'pref', 'set', 'lanes.scratch', dir);
    assert.notEqual(r.status, 0, `${dir}: ${r.out}`);
    assert.match(r.out, why, dir);
  };
  refused('/usr/local/scratch', /system directory every lane sees/);
  refused(join(custRepo, 'scratch'), /inside workspace customer's repository/);
  refused(join(e.home, 'scratch'), /inside Callboard's home/);
  refused('/home', /holds it/);
  const shared = join(e.dir, 'shared');
  mkdirSync(shared);
  e.cb('pref', 'set', 'lanes.shared', shared);
  refused(join(shared, 'scratch'), /inside a path every lane sees \(lanes\.shared\)/);
  assert.match(e.cbRaw({}, 'pref', 'set', '--workspace', 'customer', 'lanes.scratch', join(e.dir, 'x')).out, /set only on a global layer/);
});

test('plan shows a lane\'s harness flags as the launch sets them: Codex in full access and Claude Code with its sandbox off, approval prompts kept', { skip: noBwrap }, (t) => {
  const { e } = twoWorkspaces(t);
  for (const h of ['codex', 'claude']) {
    const dir = join(e.dir, `${h}-profile`);
    mkdirSync(dir);
    e.cb('workspace', 'set', 'customer', `--${h}`, dir);
  }
  e.cb('template', 'set', 'mixed', '--author', 'codex', '--author-permission', 'workspace-write/on-request', '--reviewer', 'claude');
  e.cb('plan', 'custwork.1', '--template', 'mixed');
  const lines = e.cb('plan', 'show', 'custwork.1').split('\n').filter((x) => /^ +(command|lane command) /.test(x));
  assert.equal(lines.length, 4, lines.join('\n'));
  const [codexCmd, codexLane, claudeCmd, claudeLane] = lines;
  for (const l of [codexCmd!, codexLane!]) assert.match(l, / -s danger-full-access -a on-request/);
  for (const l of [claudeCmd!, claudeLane!]) assert.match(l, /<hook settings; sandbox off>/);
});

test('a signal in a lane\'s spool directory that names another workspace\'s task is rejected, whatever it claims', (t) => {
  const { e } = twoWorkspaces(t);
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  const dir = join(e.home, 'spool', 'customer');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '000000000000001-ask-aaaa.json'), JSON.stringify({ kind: 'ask', task: 'iopwork.1', text: 'let me in', participant: 'iopwork.1.author' }));
  writeFileSync(join(dir, '000000000000002-ask-bbbb.json'), JSON.stringify({ kind: 'ask', task: 'custwork.1', text: 'mine', participant: 'iopwork.1.author' }));
  mkdirSync(join(e.home, 'spool', 'nobody'));
  writeFileSync(join(e.home, 'spool', 'nobody', '000000000000003-ask-cccc.json'), JSON.stringify({ kind: 'ask', task: 'custwork.1', text: 'who' }));
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT 1 FROM questions'), []);
  const reasons = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);
  assert.deepEqual(reasons, [
    "a ask signal from workspace customer's lane names task iopwork.1, which is not workspace customer's; a lane sends signals only for its own workspace",
    "a ask signal from workspace customer's lane names participant iopwork.1.author, which is not workspace customer's; a lane sends signals only for its own workspace",
    'a ask signal in spool directory nobody, which belongs to no workspace',
  ]);
  assert.deepEqual(readdirSync(dir), []);
});

test('a derive from a lane into a repository that is not its workspace\'s waits for the developer, naming the workspace that owns it', (t) => {
  const { e, custRepo } = twoWorkspaces(t);
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  // Delivery stays off, so nothing starts; the lane's reason comes before the others.
  const dir = join(e.home, 'spool', 'customer');
  mkdirSync(dir, { recursive: true });
  const note = (repo: string, branch: string, n: number) => writeFileSync(join(dir, `00000000000000${n}-derive-aaa${n}.json`),
    JSON.stringify({ kind: 'derive', task: 'custwork.1', participant: 'custwork.1.author', repo, branch, base: 'main', title: 'More', note: 'go on', inputs: [] }));
  const elsewhere = gitRepo(e, 'unowned-repo');
  note(e.repo, 'feat/x', 1);
  note(elsewhere, 'feat/y', 2);
  note(custRepo, 'feat/z', 3);
  e.cb('tick');
  const dvs = rows<{ repo: string; status: string; reason: string | null }>(e, 'SELECT repo, status, reason FROM derivations ORDER BY id');
  assert.equal(dvs.length, 3, JSON.stringify(rows(e, 'SELECT reason FROM rejected_signals')));
  assert.equal(dvs[0]!.status, 'proposed');
  assert.match(dvs[0]!.reason!, /^this derive came from workspace customer's lane, and .* is workspace iop's repository: starting it would bind that repository into the lane$/);
  assert.equal(dvs[1]!.status, 'proposed');
  assert.match(dvs[1]!.reason!, /is not one of workspace customer's repositories: starting it would bind .* into the lane/);
  // Its own repository is judged as before.
  assert.match(dvs[2]!.reason!, /^custwork is in shadow mode/);
});

test('a lane\'s status-line figures count only for its own workspace\'s launches', (t) => {
  const { e } = twoWorkspaces(t);
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const w = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  const ins = w.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'x', '2026-01-01T00:00:00Z')");
  ins.run(901, 'iopwork.1.author');
  ins.run(902, 'custwork.1.author');
  t.after(() => w.close());
  const record = (n: number) => JSON.stringify({ at: '2026-01-01T00:00:00Z', cost: n });
  mkdirSync(join(e.home, 'status', 'customer'), { recursive: true });
  writeFileSync(join(e.home, 'status', 'customer', 'L901.json'), record(1));
  writeFileSync(join(e.home, 'status', 'customer', 'L902.json'), record(2));
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  t.after(() => {
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  assert.equal(readStatus(w, 901), null, "customer's lane wrote a file for iop's launch");
  assert.deepEqual(readStatus(w, 902), { at: '2026-01-01T00:00:00Z', cost: 2 });
});

test('lanes.shared and lanes.paths refuse the home directory, Callboard\'s home, and other workspaces\' repositories and profiles', (t) => {
  const { e, custRepo, iopProfile } = twoWorkspaces(t);
  const refused = (args: string[], re: RegExp) => {
    const r = e.cbRaw({}, 'pref', 'set', ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, re);
  };
  refused(['lanes.shared', '~'], /is your home directory/);
  refused(['lanes.shared', e.home], /is inside Callboard's home/);
  refused(['lanes.shared', e.dir], /holds Callboard's home/);
  refused(['lanes.shared', custRepo], /is inside workspace customer's repository/);
  refused(['lanes.shared', `/usr/share,${iopProfile}`], /is inside workspace iop's fake profile/);
  refused(['--workspace', 'customer', 'lanes.paths', e.repo], /is inside workspace iop's repository/);
  // A link is judged where it leads, as bwrap would follow it.
  const alias = join(e.dir, 'shared-alias');
  symlinkSync(e.home, alias);
  refused(['lanes.shared', alias], new RegExp(`${alias} is a link to ${e.home}; .* is inside Callboard's home`));
  const toIop = join(e.dir, 'iop-alias');
  symlinkSync(iopProfile, toIop);
  refused(['--workspace', 'customer', 'lanes.paths', toIop], /is a link to .*; .* is inside workspace iop's fake profile/);
  refused(['--workspace', 'customer', 'lanes.shared', '/usr/share'], /set only on a global layer/);
  refused(['lanes.paths', '/usr/share'], /set only on a workspace layer/);
  refused(['lanes.enabled', 'on'], /set only on a workspace layer/);
  // A workspace's own repository may go in its own paths; another's may not.
  assert.match(e.cb('pref', 'set', '--workspace', 'customer', 'lanes.paths', `${custRepo}:rw`), /lanes\.paths set on workspace customer/);
  // A profile the developer's own sessions use outside lanes is named in lanes show.
  const codexHome = join(e.dir, 'codex-default');
  mkdirSync(codexHome);
  e.cb('workspace', 'set', 'customer', '--codex', codexHome);
  assert.match(e.cbRaw({ CODEX_HOME: codexHome }, 'lanes', 'show', 'customer').out,
    /Warning: profile .*codex-default is the default codex profile, which your own sessions outside lanes use too: this lane can read the transcripts and memory of every project in it/);
  assert.doesNotMatch(e.cb('lanes', 'show', 'customer'), /default codex profile/);
  // lanes.env values never reach the event log.
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.env', 'API_TOKEN=hunter2');
  assert.deepEqual(rows(e, "SELECT 1 FROM events WHERE detail LIKE '%hunter2%'"), []);
  assert.match(e.cb('pref', 'show', '--workspace', 'customer'), /lanes\.env +API_TOKEN=hunter2/);
});

test("lanes show warns, for both workspaces, when a folder of one holds the other's", (t) => {
  const { e, custRepo, custProfile, iopProfile } = twoWorkspaces(t);
  const warnings = (w: string) => e.cb('lanes', 'show', w).split('\n').filter((l) => l.startsWith('  Warning: ')).map((l) => l.slice('  Warning: '.length));
  assert.deepEqual([warnings('iop'), warnings('customer')], [[], []], 'apart: no warning');

  // Reported: customer's profile in a folder of iop's repository.
  const inRepo = join(e.repo, 'profiles', 'customer');
  mkdirSync(inRepo, { recursive: true });
  e.cb('workspace', 'set', 'customer', '--fake', inRepo);
  assert.deepEqual(warnings('iop'), [`repository ${e.repo} holds workspace customer's fake profile ${inRepo}: this lane can read it`]);
  assert.deepEqual(warnings('customer'), [`fake profile ${inRepo} lies inside workspace iop's repository ${e.repo}: workspace iop's lane can read it`]);

  // A profile inside the other's profile, named through a link: a lane writes its own profile, and all it holds.
  const inProfile = join(iopProfile, 'nested');
  mkdirSync(inProfile);
  const alias = join(e.dir, 'nested-alias');
  symlinkSync(inProfile, alias);
  e.cb('workspace', 'set', 'customer', '--fake', alias);
  assert.deepEqual(warnings('iop'), [`fake profile ${iopProfile} holds workspace customer's fake profile ${alias}: this lane can read and write it`]);
  assert.deepEqual(warnings('customer'), [`fake profile ${alias} lies inside workspace iop's fake profile ${iopProfile}: workspace iop's lane can read and write it`]);

  // A profile that holds the other's repository.
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  const held = join(custProfile, 'work');
  mkdirSync(held);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: held, stdio: 'pipe' });
  e.cb('initiative', 'add', 'iopmore', '--workspace', 'iop', '--name', 'Iop More', '--repo', held, '--delivery', 'off');
  assert.deepEqual(warnings('customer'), [`fake profile ${custProfile} holds workspace iop's repository ${held}: this lane can read and write it`]);
  assert.deepEqual(warnings('iop'), [`repository ${held} lies inside workspace customer's fake profile ${custProfile}: workspace customer's lane can read and write it`]);
  // A worktree placed by hand in the other's repository.
  const placed = join(custRepo, 'iop-author');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair', '--author-worktree', placed);
  const has = (w: string, line: string) => assert.ok(warnings(w).includes(line), `${line}\nnot in:\n${warnings(w).join('\n')}`);
  has('iop', `worktree ${placed} lies inside workspace customer's repository ${custRepo}: workspace customer's lane can read it`);
  has('customer', `repository ${custRepo} holds workspace iop's worktree ${placed}: this lane can read it`);
  // A warning blocks nothing.
  assert.match(e.cb('lanes', 'show', 'customer'), /Workspace customer: lane on/);
});

test("lanes show names the access a worktree gives, not its repository's, and the repositories each side tracks", (t) => {
  const { e, custRepo, custProfile } = twoWorkspaces(t);
  const warnings = (w: string) => e.cb('lanes', 'show', w).split('\n').filter((l) => l.startsWith('  Warning: ')).map((l) => l.slice('  Warning: '.length));
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  assert.deepEqual([warnings('iop'), warnings('customer')], [[], []], "worktrees in their own workspace's repository: no warning");

  // A worktree in its usual place, inside the repository a lane only reads, is written by the lane.
  const worktree = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = 'iopwork.1.author'")[0]!.worktree;
  assert.ok(worktree.startsWith(`${e.repo}/`), worktree);
  const inside = join(worktree, 'profile');
  mkdirSync(inside, { recursive: true });
  e.cb('workspace', 'set', 'customer', '--fake', inside);
  assert.deepEqual(warnings('iop'), [`worktree ${worktree} holds workspace customer's fake profile ${inside}: this lane can read and write it`]);
  assert.deepEqual(warnings('customer'), [`fake profile ${inside} lies inside workspace iop's worktree ${worktree}: workspace iop's lane can read and write it`]);

  // A repository the other workspace tracks for docs.
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO tracked (task_id, repo) VALUES ('iopwork.1', ?)").run(custRepo);
  db.close();
  assert.deepEqual(warnings('iop'), [`tracked repository ${custRepo} is workspace customer's: this lane reads it`]);
  assert.deepEqual(warnings('customer'), [`repository ${custRepo} is also workspace iop's tracked repository: this lane can read it, and workspace iop's lane can read it`]);
});

test('lanes show names the access of the mount that wins: a read-only repository in a written profile, and the written PR-body directory in a read-only repository', (t) => {
  const { e, custProfile, iopProfile } = twoWorkspaces(t);
  const warnings = (w: string) => e.cb('lanes', 'show', w).split('\n').filter((l) => l.startsWith('  Warning: ')).map((l) => l.slice('  Warning: '.length));

  // iop writes its profile, and only reads the repository inside it, where customer's profile is.
  const repo = join(iopProfile, 'repo');
  const inRepo = join(repo, 'customer');
  mkdirSync(inRepo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, stdio: 'pipe' });
  e.cb('initiative', 'add', 'iopmore', '--workspace', 'iop', '--name', 'Iop More', '--repo', repo, '--delivery', 'off');
  e.cb('workspace', 'set', 'customer', '--fake', inRepo);
  assert.deepEqual(warnings('iop'), [`repository ${repo} holds workspace customer's fake profile ${inRepo}: this lane can read it`]);
  assert.deepEqual(warnings('customer'), [`fake profile ${inRepo} lies inside workspace iop's repository ${repo}: workspace iop's lane can read it`]);

  // iop only reads its repository, and its authors write their PR bodies in one directory of it.
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  assert.deepEqual([warnings('iop'), warnings('customer')], [[], []]);
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  const inBodies = join(e.repo, '.callboard-worktrees', 'pr-bodies', 'customer');
  mkdirSync(inBodies, { recursive: true });
  e.cb('workspace', 'set', 'customer', '--fake', inBodies);
  assert.deepEqual(warnings('iop'), [`repository ${e.repo} holds workspace customer's fake profile ${inBodies}: this lane can read and write it`]);
  assert.deepEqual(warnings('customer'), [`fake profile ${inBodies} lies inside workspace iop's repository ${e.repo}: workspace iop's lane can read and write it`]);
});

test('lanes show says which lane reads the other\'s files when one repository lies inside another, and keeps one wording for a repository both use', (t) => {
  const { e, custRepo } = twoWorkspaces(t);
  const warnings = (w: string) => e.cb('lanes', 'show', w).split('\n').filter((l) => l.startsWith('  Warning: ')).map((l) => l.slice('  Warning: '.length));
  const nested = join(e.repo, 'nested');
  mkdirSync(nested);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: nested, stdio: 'pipe' });
  e.cb('workspace', 'set', 'inner', '--fake', e.profile('inner'));
  e.cb('initiative', 'add', 'innerwork', '--workspace', 'inner', '--name', 'Inner Work', '--repo', nested, '--delivery', 'off');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  // iop's lane reads the inner checkout; inner's lane sees nothing of iop's.
  assert.deepEqual([warnings('iop'), warnings('inner')], [
    [`repository ${e.repo} holds workspace inner's repository ${nested}: this lane can read it`],
    [`repository ${nested} lies inside workspace iop's repository ${e.repo}: workspace iop's lane can read it`],
  ]);

  // One repository both use: each lane sees the other's worktrees.
  e.cb('initiative', 'add', 'shared', '--workspace', 'customer', '--name', 'Shared', '--repo', nested, '--delivery', 'off');
  assert.ok(warnings('inner').includes(`repository ${nested} also holds workspace customer's work: this lane sees its worktrees there`));
  assert.ok(warnings('customer').includes(`repository ${nested} also holds workspace inner's work: this lane sees its worktrees there`));

  // A repository iop tracks for docs, inside customer's: each lane reads it.
  const source = join(custRepo, 'source');
  mkdirSync(source);
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO tracked (task_id, repo) VALUES ('iopwork.1', ?)").run(source);
  db.close();
  assert.ok(warnings('iop').includes(`tracked repository ${source} is workspace customer's: this lane reads it`));
  assert.ok(warnings('iop').includes(`tracked repository ${source} lies inside workspace customer's repository ${custRepo}: workspace customer's lane can read it`));
});
