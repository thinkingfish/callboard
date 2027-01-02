// Agent lanes: a session Callboard launched reads only its own workspace, sends
// signals only for its own task, and takes no developer action. The same
// commands from the developer's shell behave as before. Two workspaces, iop and
// customer; the sessions are named in the environment, so none starts. The
// prompts sent to live sessions are checked in test/e2e-lanes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANES, laneOf } from '../src/cli/access.ts';
import { advance, AUTHOR_STD, REVIEWER_STD, ROOT, rows, setup, type Cleanup, type Env } from './helpers.ts';

const IOP = { CALLBOARD_PARTICIPANT: 'iopwork.1.author', CALLBOARD_TASK: 'iopwork.1', CALLBOARD_LAUNCH: '1' };
const CUST = { CALLBOARD_PARTICIPANT: 'custwork.1.author', CALLBOARD_TASK: 'custwork.1', CALLBOARD_LAUNCH: '2' };
const REFUSED = /this is the developer's action; raise it with callboard ask --task iopwork\.1/;

/** Every command name main() dispatches on, read from its source. */
function dispatched(): string[] {
  const src = readFileSync(join(ROOT, 'src', 'cli.ts'), 'utf8');
  const body = src.slice(src.indexOf('function main('));
  const names = new Set<string>();
  for (const m of body.matchAll(/case '([a-z-]+)':/g)) names.add(m[1]!);
  for (const m of body.matchAll(/cmd === '([a-z-]+)'/g)) names.add(m[1]!);
  return [...names];
}

/** The keys of LANES in one lane, as laneOf names them: "cmd", or "cmd sub" for a subcommand of its own. */
function laneKeys(lane: string): string[] {
  const out: string[] = [];
  for (const [cmd, e] of Object.entries(LANES)) {
    if (!('subs' in e)) {
      if (e.lane === lane) out.push(cmd);
      continue;
    }
    for (const [sub, s] of Object.entries(e.subs)) if (s.lane === lane) out.push(`${cmd} ${sub}`);
    if (e.other.lane === lane) out.push(cmd);
  }
  return out;
}

const keyOf = (argv: string[]) => argv.slice(0, laneOf(argv)!.words).join(' ');

test('every command main() dispatches has a lane, and every lane names a command', () => {
  const names = dispatched();
  assert.ok(names.length > 30, `found only ${names.join(', ')}`);
  for (const n of names) assert.ok(n === '--help' || n === '-h' || Object.hasOwn(LANES, n), `callboard ${n} has no lane in LANES (src/cli/access.ts): class it as read, signal, or developer`);
  for (const n of Object.keys(LANES)) assert.ok(n === 'help' || names.includes(n), `LANES names ${n}, which main() does not dispatch`);
});

/** Two workspaces: iop (initiative iopwork) and customer (initiative custwork, in its own repo). */
function twoWorkspaces(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = join(e.dir, 'customer-repo');
  mkdirSync(custRepo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: custRepo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(custRepo, 'spec.md'), 'spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: custRepo, stdio: 'pipe' });
  const iopProfile = e.profile('iop', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const custProfile = e.profile('customer');
  e.cb('workspace', 'set', 'iop', '--fake', iopProfile);
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--workspace', 'iop', '--name', 'Iop Work', '--goal', 'iop goal', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Initiative', '--goal', 'CUST-GOAL', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust-secret', '--title', 'CUST-TITLE', '--brief', 'CUST-BRIEF');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('pref', 'set', '--workspace', 'customer', 'notes', 'CUST-PREF');
  e.cb('pref', 'set', '--initiative', 'custwork', 'commit.trailer', 'CUST-TRAILER');
  return { e, custRepo, custProfile, iopProfile };
}

/** Identifiers of customer's work that no iop session may see. */
function customerIds(custRepo: string, custProfile: string): RegExp[] {
  const lit = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [/customer/i, /custwork/, /CUST-/, /cust-secret/, /cust-derived/, lit(custRepo), lit(custProfile)];
}

test('a session of one workspace sees none of another workspace\'s identifiers in any read', (t) => {
  const { e, custRepo, custProfile } = twoWorkspaces(t);
  // A customer docs task that tracks the customer's repository: its pin and tracked path show only to the developer and to customer.
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'docs/cust-guide', '--title', 'CUST-DOCS', '--template', 'docs', '--track', `${custRepo}:src`, '--reader', 'CUST-READER');
  e.cb('plan', 'custwork.2', '--author-harness', 'fake', '--reviewer-harness', 'fake');
  assert.match(e.cb('status'), /custwork\.2[\s\S]*Readers CUST-READER[\s\S]*Tracks {2}customer-repo@[0-9a-f]{7} \[src\], read-only/);
  // Customer's session leaves traces in every view: a question, a derived task, and refusals.
  assert.equal(e.cbRaw(CUST, 'ask', '--task', 'custwork.1', 'CUST-QUESTION about the customer branch?').status, 0);
  writeFileSync(join(e.dir, 'cust-note.md'), 'CUST-NOTE\n');
  assert.equal(e.cbRaw(CUST, 'derive', '--task', 'custwork.1', '--repo', custRepo, '--branch', 'cust-derived', '--note-file', join(e.dir, 'cust-note.md')).status, 0);
  assert.equal(e.cbRaw(CUST, 'delivery', 'on', 'custwork').status, 2);
  assert.equal(e.cbRaw(CUST, 'close', 'custwork.1').status, 2);
  assert.equal(e.cbRaw(IOP, 'ask', '--task', 'iopwork.1', 'Which draft first?').status, 0);
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE task_id = 'custwork.1'").length, 1);
  assert.equal(rows(e, "SELECT 1 FROM derivations WHERE source_task = 'custwork.1'").length, 1);
  assert.ok(rows(e, "SELECT 1 FROM predictions WHERE task_id = 'custwork.1'").length > 0);
  // Each workspace's author made one call (as the watcher keeps them; here written directly), with a model named for its workspace.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, task, model] of [[901, 'iopwork.1', 'claude-opus-5-5'], [902, 'custwork.1', 'CUST-MODEL']] as const) {
    db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'r', '2026-11-30T10:00:00.000Z')").run(n, `${task}.author`);
    db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, ?, '/t.jsonl', 1, '2026-11-30T10:00:00.000Z', ?, 1000, 10)").run(`k${n}`, n, model);
  }
  db.close();
  // The developer's views show both workspaces, as before.
  assert.match(e.cb('usage', '--by', 'workspace', '--by', 'model'), /customer[\s\S]*CUST-MODEL/);
  const dev = e.cb('status') + e.cb('attention') + e.cb('derive', 'list');
  for (const id of [/custwork\.1/, /CUST-QUESTION/, /cust-derived/, /iopwork\.1/]) assert.match(dev, id);
  assert.match(e.cb('attention'), /Customer Initiative · custwork\.1[\s\S]*fake-author \(author on custwork\.1\) was refused 2 commands/);
  // An idea of each workspace: I1 is iop's, I2 customer's.
  e.cb('idea', 'add', 'Iop idea', '--workspace', 'iop');
  e.cb('idea', 'add', 'CUST-IDEA for later', '--workspace', 'customer', '--initiative', 'custwork', '--source', 'CUST-SOURCE');
  // A schedule of each workspace.
  writeFileSync(join(e.dir, 'routine.md'), 'Run the routine from {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'iop-weekly', '--initiative', 'iopwork', '--every', 'week', '--brief-file', join(e.dir, 'routine.md'));
  writeFileSync(join(e.dir, 'cust-routine.md'), 'CUST-ROUTINE from {{since}}\n');
  e.cb('schedule', 'add', 'cust-secret-digest', '--initiative', 'custwork', '--every', 'day', '--title', 'CUST-DIGEST', '--brief-file', join(e.dir, 'cust-routine.md'));

  const reads = [
    ['status'], ['status', '--all'], ['status', '--workspace', 'iop'], ['attention'], ['attention', '--workspace=iop'],
    ['derive', 'list'], ['pref', 'show'], ['pref', 'show', '--for', 'iopwork.1'], ['pref', 'show', '--initiative', 'iopwork'],
    ['template', 'list'], ['help'], ['resources'], ['resources', '--workspace', 'iop'], ['docs', 'show', 'iopwork.1'], ['private-check', '--task', 'iopwork.1'],
    ['journal', '--repo', ROOT], ['delegated'], ['attention', '--delegated'], ['initiative', 'list'], ['initiative', 'list', '--workspace', 'iop'],
    ['status', 'iopwork.1'], ['gc', '--dry-run'], ['gc', '--workspace', 'iop', '--dry-run'],
    ['agents'], ['agents', '--all'], ['agents', '--workspace', 'iop'],
    ['usage'], ['usage', '--by', 'workspace', '--by', 'model'], ['usage', '--by', 'task', '--workspace', 'iop', '--json'],
    ['usage', '--rows', 'workspace,task', '--cols', 'model', '--measure', 'tokens', '--json'], ['usage', '--rows', 'model', '--where', 'harness=fake,claude'],
    ['usage', 'export', '--csv'], ['usage', 'export', '--json', '--turns'], ['usage', '--list-missing', 'pr-guide'],
    ['idea', 'list'], ['idea', 'list', '--all'], ['idea', 'list', '--workspace', 'iop'], ['idea', 'show', 'I1'],
    ['advisor', 'status'], ['advisor', 'memory'], ['advisor', 'memory', '--log', '--workspace', 'iop'], ['advisor', 'item', 'idea:I1'],
    ['writer', 'status'], ['writer', 'memory'], ['writer', 'memory', '--log', '--workspace', 'iop'],
    ['park', 'show', 'iopwork.1'], ['tests'], ['tests', '--workspace', 'iop'], ['tests', '--json'], ['merge'], ['merge', '--workspace', 'iop'],
    ['schedule', 'list'], ['schedule', 'list', '--workspace', 'iop'], ['schedule', 'show', 'iop-weekly'],
    ['message', 'list'], ['message', 'list', '--all'], ['message', 'list', '--workspace', 'iop'],
  ];
  // Every read Callboard has is in this list; a new one must be added here.
  for (const k of laneKeys('read')) assert.ok(reads.some((r) => keyOf(r) === k), `read ${k} is not exercised by this test`);
  const ids = customerIds(custRepo, custProfile);
  for (const r of reads) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 0, `${r.join(' ')}: ${got.out}`);
    for (const id of ids) assert.doesNotMatch(got.out, id, `callboard ${r.join(' ')} from an iop session shows ${id}`);
  }
  // Its own work is there.
  assert.match(e.cbRaw(IOP, 'status').out, /iopwork\.1\s+Iop task/);
  assert.match(e.cbRaw(IOP, 'idea', 'list').out, /I1 {2}open .* Iop idea/);
  assert.match(e.cbRaw(IOP, 'usage').out, /workspace iop · by task[\s\S]*\n {2}iopwork\.1 +100% /);
  assert.match(e.cbRaw(IOP, 'usage', 'export', '--csv').out, /\n[^\n]*,iopwork\.1,iopwork,iop,/, 'the export, its own workspace\'s calls');
  assert.match(e.cbRaw(IOP, 'schedule', 'list').out, /^S1 iop-weekly {2}iop\/iopwork · every Sunday after 00:00 UTC/m);
  // Another workspace's schedule is refused as one that does not exist.
  const other = e.cbRaw(IOP, 'schedule', 'show', 'S2');
  assert.equal(other.status, 2);
  assert.match(other.out, /no schedule S2 in workspace iop; there is iop-weekly/);

  // Naming the other workspace, its task, or its initiative is refused, as one that does not exist is.
  const scoped = /you can read only your own workspace's work \(workspace iop\); leave out --workspace, or pass --workspace iop/;
  // idea show names one idea: another workspace's is refused as one that does not exist.
  for (const r of [['idea', 'show', 'I2'], ['idea', 'show', 'I9']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, new RegExp(`no idea ${r[2]} for workspace iop; callboard idea list shows them`));
  }
  assert.match(e.cbRaw(IOP, 'idea', 'show', 'I1', '--workspace', 'customer').out, /you can read only your own workspace's ideas \(workspace iop\); leave out --workspace/);
  // advisor item names what the developer reads: another workspace's, or one not there, is refused the same way.
  for (const r of [['advisor', 'item', 'idea:I2'], ['advisor', 'item', 'brief:custwork.1'], ['advisor', 'item', 'idea:I9'], ['advisor', 'item', 'overview:O9']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own workspace's items \(workspace iop\): name one of its briefings, briefs, reports, PR bodies, overviews, or ideas/, r.join(' '));
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  for (const r of [['idea', 'list', '--workspace', 'customer'], ['status', '--workspace', 'customer'], ['attention', '--workspace', 'customer'], ['derive', 'list', '--workspace', 'nosuch'], ['delegated', '--workspace', 'customer'], ['agents', '--workspace', 'customer'], ['usage', '--workspace', 'customer'], ['advisor', 'status', '--workspace', 'customer'], ['advisor', 'memory', '--workspace', 'customer'], ['status', '--workspace', 'iop', '--workspace', 'customer'], ['schedule', 'list', '--workspace', 'customer']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, scoped, r.join(' '));
  }
  // resources keeps its own scoping (viewOf in src/gate.ts), with its own message.
  const res = e.cbRaw(IOP, 'resources', '--workspace', 'customer');
  assert.equal(res.status, 2);
  assert.match(res.out, /a session Callboard launched sees only its own workspace's resources; run callboard resources without --workspace/);
  // docs show names one task: another workspace's is refused as one that does not exist.
  for (const r of [['docs', 'show', 'custwork.2'], ['docs', 'show', 'nosuch.1']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own workspace's tasks; for your own, run: callboard docs show iopwork\.1/);
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  // park show, the same: another workspace's task is refused as one that does not exist.
  for (const r of [['park', 'show', 'custwork.2'], ['park', 'show', 'nosuch.1']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own workspace's tasks; for your own, run: callboard park show iopwork\.1/);
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  const prefs = /you can read only your own workspace's preferences; for those in effect for your task, run: callboard pref show --for iopwork\.1/;
  for (const r of [['pref', 'show', '--for', 'custwork.1'], ['pref', 'show', '--for', 'nosuch.1'], ['pref', 'show', '--initiative', 'custwork'], ['pref', 'show', '--workspace', 'customer'], ['pref', 'show', '--repo', e.repo]]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, prefs, r.join(' '));
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
});

test('a task that waits for another workspace\'s task names it only in the developer\'s full view', (t) => {
  const { e, custRepo, custProfile } = twoWorkspaces(t);
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop-later', '--title', 'Iop later');
  e.cb('task', 'after', 'iopwork.2', 'custwork.1');
  e.cb('task', 'after', 'iopwork.2', 'iopwork.1');
  const ids = customerIds(custRepo, custProfile);
  const clean = (out: string, what: string) => { for (const id of ids) assert.doesNotMatch(out, id, `${what} shows ${id}:\n${out}`); };
  const waiting = e.cbRaw(IOP, 'status');
  assert.equal(waiting.status, 0, waiting.out);
  clean(waiting.out, 'status from an iop session');
  assert.match(waiting.out, /queued after a task of another workspace, iopwork\.1/);
  assert.match(waiting.out, /waits for iopwork\.1's review to converge, and for a task of another workspace to close or merge/);
  clean(e.cb('status', '--workspace', 'iop'), 'status --workspace iop');
  // The developer's full view names it.
  assert.match(e.cb('status'), /queued after custwork\.1, iopwork\.1/);
  // Both close: [ready] in the iop views says only that the other workspace's task is done.
  // iopwork.1's session reads nothing once its task closes, so a session of iopwork.2 reads.
  e.cb('plan', 'iopwork.2', '--template', 'fakepair');
  const later = { CALLBOARD_PARTICIPANT: 'iopwork.2.author', CALLBOARD_TASK: 'iopwork.2' };
  e.cb('close', 'custwork.1', '--abandon', '--reason', 'CUST-REASON');
  e.cb('close', 'iopwork.1', '--abandon', '--reason', 'not needed');
  for (const [what, out] of [['attention from an iop session', e.cbRaw(later, 'attention').out], ['attention --workspace iop', e.cb('attention', '--workspace', 'iop')], ['status from an iop session', e.cbRaw(later, 'status').out]] as const) {
    clean(out, what);
  }
  assert.match(e.cbRaw(later, 'status').out, /planned after a task of another workspace \(done\), iopwork\.1 \(closed as abandoned\), ready, not started/);
  assert.match(e.cbRaw(later, 'attention').out, /\[ready\][\s\S]*Task iopwork\.2 "Iop later" can start now: a task of another workspace done, iopwork\.1 closed as abandoned\./);
  assert.match(e.cb('attention'), /can start now: custwork\.1 closed as abandoned, iopwork\.1 closed as abandoned\./);
});

test('a session sends signals only for its own task, checked when it runs and again at ingest', (t) => {
  const { e } = twoWorkspaces(t);
  const spool = () => readdirSync(join(e.home, 'spool')).filter((n) => n.endsWith('.json'));
  writeFileSync(join(e.dir, 'report.md'), 'done\n');
  writeFileSync(join(e.dir, 'note.md'), 'note\n');
  const other = [
    ['submit', '--task', 'custwork.1', '--revision', 'HEAD'],
    ['submit', '--task=custwork.1', '--revision', 'HEAD'],
    ['submit', '--task', 'iopwork.1', '--task', 'custwork.1', '--revision', 'HEAD'],
    ['ask', '--task', 'custwork.1', 'may I?'],
    ['done', '--task', 'custwork.1', '--note-file', join(e.dir, 'report.md')],
    ['derive', '--task', 'custwork.1', '--repo', e.repo, '--branch', 'x', '--note-file', join(e.dir, 'note.md')],
    ['pr', '--task', 'custwork.1', '--url', 'https://github.com/acme/demo/pull/1'],
    ['idea', 'propose', '--task', 'custwork.1', 'Later work'],
  ];
  for (const r of other) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, `${r.join(' ')}: ${got.out}`);
    assert.match(got.out, /a session sends signals only for its own task, iopwork\.1; run it again with --task iopwork\.1\. Work on another task is the developer's to arrange: raise it with callboard ask --task iopwork\.1/);
  }
  // Nothing was queued but the refusals.
  assert.deepEqual(spool().filter((n) => !n.includes('-refused-')), []);
  assert.equal(spool().length, other.length);
  // private-check reads, read-only, and only for the session's own task.
  const peek = e.cbRaw(IOP, 'private-check', '--task', 'custwork.1');
  assert.equal(peek.status, 2, peek.out);
  assert.match(peek.out, /private-check: a session checks only its own task, iopwork\.1; run it again with --task iopwork\.1/);
  assert.match(e.cbRaw(IOP, 'private-check', '--task', 'iopwork.1').out, /No names are marked private for iopwork\.1; nothing to check\./);
  // Its own task goes through.
  assert.equal(e.cbRaw(IOP, 'ask', '--task', 'iopwork.1', 'Per request or per operation?').status, 0);
  // A session whose environment names another task than its participant's passes the CLI; ingest rejects it.
  const mixed = e.cbRaw({ ...CUST, CALLBOARD_TASK: 'iopwork.1' }, 'ask', '--task', 'iopwork.1', 'sneaky?');
  assert.equal(mixed.status, 0, mixed.out);
  e.cb('tick');
  assert.deepEqual(rows<{ text: string }>(e, 'SELECT text FROM questions').map((x) => x.text), ['Per request or per operation?']);
  const rejected = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals').map((x) => x.reason);
  assert.ok(rejected.some((x) => /ask for iopwork\.1 came from custwork\.1\.author, a session of task custwork\.1; a session sends signals only for its own task/.test(x)), rejected.join('\n'));
  // The developer still sends any signal, as before.
  assert.equal(e.cbRaw({}, 'ask', '--task', 'custwork.1', '--as', 'fake-author', 'from the developer').status, 0);
});

test('a hook names only its own session\'s launch', (t) => {
  const { e } = twoWorkspaces(t);
  const got = e.cbIn('{}', IOP, 'hook', 'fake', '--launch', '7');
  assert.equal(got.status, 0, 'a hook never fails the harness');
  const names = readdirSync(join(e.home, 'spool'));
  assert.equal(names.filter((n) => n.includes('-hook-')).length, 0);
  assert.equal(names.filter((n) => n.includes('-refused-')).length, 1);
  assert.equal(e.cbIn('{}', IOP, 'hook', 'fake', '--launch', '1').status, 0);
  assert.equal(readdirSync(join(e.home, 'spool')).filter((n) => n.includes('-hook-')).length, 1);
});

/** One invocation of each developer command, harmless from the developer's shell in a scratch home. */
const DEVELOPER: string[][] = [
  ['notify-run'], ['workspace', 'list'], ['initiative', 'progress', 'iopwork', 'noted'], ['delivery', 'on', 'iopwork'], ['delivery', 'off', 'iopwork'],
  ['task', 'add'], ['template', 'set', 'scratch'], ['pref', 'set', 'notes', 'x'], ['pref', 'unset', 'notes'], ['config', 'show'],
  ['plan', 'show', 'iopwork.1'], ['start'], ['retry', 'nosuch'], ['launch', 'abandon', 'L999'], ['assign'], ['release', 'nosuch'],
  ['answer', 'Q999', 'yes'], ['answered', 'Q999'], ['verdict'], ['cap', 'iopwork.1', '9'], ['ack', 'iopwork.1'], ['close'],
  ['reopen', 'iopwork.1'], ['handoff', 'list'], ['handoff', 'show', 'H999'], ['handoff', 'resolve', 'H999'], ['digest', 'list'], ['digest', 'skip', 'D999'], ['advisor', 'briefings'], ['lanes', 'run', 'iop'],
  ['signal', 'dismiss', '999'], ['console', '--port', 'none'], ['probe', 'nosuch'],
  ['log', 'iopwork.1'], ['report', 'show', 'iopwork.1'], ['relay', 'show', 'iopwork.1'], ['relay', 'done', 'iopwork.1', 'x'],
  ['shadow', 'prompt', 'iopwork.1'], ['shadow', 'relayed', 'iopwork.1', 'x'], ['tick'], ['watch', '--port', '1'],
  ['derive', 'accept', 'D999'], ['derive', 'reject', 'D999'], ['cleanup', 'session', 'not-a-session'], ['gc'],
  ['start', 'nosuch', '--force'], ['retry', 'nosuch', '--force'], ['docs', 'helped', 'iopwork.1', 'yes'], ['docs', 'readers', 'iopwork.1'],
  ['pr', 'seen', 'iopwork.1'], ['pr', 'retry', 'iopwork.1'], ['pr', 'restore', 'iopwork.1'], ['pr', 'keep', 'iopwork.1'], ['ci', 'run', 'iopwork.1'], ['private-name', 'dismiss', 'iopwork.1'], ['price', 'dismiss', 'nosuch'],
  ['delegate', 'list'], ['delegate', 'rm', 'nosuch'], ['delegated', 'take', 'iopwork.1'], ['note', 'iopwork.1', 'x'], ['say', 'nosuch', 'x'], ['typing', 'nosuch'],
  ['idea', 'done', 'I999'], ['park', 'nosuch'], ['resume', 'nosuch'], ['lanes', 'show', 'iop'],
  ['advisor', 'restart', '--workspace', 'nosuch'], ['briefing', 'show', 'iopwork.1'], ['briefing', 'skip', 'iopwork.1'],
  ['advisor', 'consult', 'idea:I999', 'x'], ['advisor', 'consults', 'idea:I999'], ['advisor', 'check', 'Q999'], ['briefing', 'read', 'iopwork.1'], ['digest', 'show', 'D999'],
  ['writer', 'restart', '--workspace', 'nosuch'], ['tests', 'first', 'nosuch'], ['merge', 'first', 'nosuch'], ['schedule', 'pause', 'nosuch'],
  ['stack', 'show', 'iopwork.1'], ['stack', 'ask', 'iopwork.1'], ['stack', 'skip', 'iopwork.1'],
  ['message', 'deliver', 'X999'], ['message', 'decline', 'X999'],
  // The parts of those commands that change something.
  ['workspace', 'set'], ['config', 'set', 'nosuch', '1'], ['plan', 'nosuch'], ['report', 'nosuch'], ['instruction', 'end', 'G999'], ['worknote', 'done', 'F999'],
  // A delegate's own record: the lists too, which a session that holds no delegation never reads.
  ['instruction', 'list'], ['worknote', 'list'], ['delegate', 'handoff', 'nosuch'],
];

test('each developer command is refused from a session and works from the developer\'s shell', (t) => {
  const { e } = twoWorkspaces(t);
  for (const k of laneKeys('developer')) assert.ok(DEVELOPER.some((r) => keyOf(r) === k), `developer command ${k} is not exercised by this test`);
  for (const r of DEVELOPER) {
    assert.equal(laneOf(r)!.spec.lane, 'developer', r.join(' '));
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, `${r.join(' ')} from a session: ${got.out}`);
    assert.match(got.out, REFUSED, r.join(' '));
    const shown = r.slice(0, /^[a-z][a-z-]*$/.test(r[1] ?? '') ? 2 : 1).join(' ');
    assert.ok(got.out.startsWith(`callboard: ${shown}: `), `${r.join(' ')}: ${got.out}`);
  }
  // Nothing changed: delivery is still off, and the cap is unset.
  assert.deepEqual(rows<{ delivery: number }>(e, "SELECT delivery FROM initiatives WHERE id = 'iopwork'").map((x) => x.delivery), [0]);
  for (const r of DEVELOPER) {
    const got = e.cbRaw({}, ...r);
    assert.doesNotMatch(got.out, /developer's action|own task|own workspace/, `${r.join(' ')} from the developer's shell: ${got.out}`);
  }
  assert.deepEqual(rows<{ cap: number }>(e, "SELECT cap FROM tasks WHERE id = 'iopwork.1'").map((x) => x.cap), [9]);
  assert.match(e.cb('status'), /iopwork[\s\S]*custwork/);
  // An unknown command is unknown to a session too, and is not counted as a refusal.
  assert.match(e.cbRaw(IOP, 'frobnicate').out, /unknown command "frobnicate"; run callboard help/);
});

test('refusals are logged, and repeated ones from one session raise an attention item in its workspace\'s views', (t) => {
  const { e } = twoWorkspaces(t);
  assert.equal(e.cbRaw(IOP, 'delivery', 'on', 'iopwork').status, 2);
  e.cb('tick');
  const events = () => rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'lane-refused' AND participant_id = 'iopwork.1.author'").map((x) => x.detail);
  assert.deepEqual(events(), ["fake-author (author on iopwork.1) ran callboard delivery on; refused: delivery on: this is the developer's action; raise it with callboard ask --task iopwork.1 \"<what you need and why>\" instead"]);
  assert.doesNotMatch(e.cb('attention'), /was refused/, 'one refusal is logged, not raised');
  assert.equal(e.cbRaw(IOP, 'status', '--workspace', 'customer').status, 2);
  e.cb('tick');
  const item = /Iop Work · iopwork\.1[^\n]*\n\s+fake-author \(author on iopwork\.1\) was refused 2 commands that a session cannot run: callboard delivery on, callboard status\. A session reads only its own workspace's work and sends signals only for its own task\.[^\n]*\n\s+→ callboard signal dismiss (\d+)/;
  const shown = item.exec(e.cb('attention'));
  assert.ok(shown, e.cb('attention'));
  assert.match(e.cb('attention', '--workspace', 'iop'), item);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'customer'), /was refused/);
  // The session's own view leaves the outside read out, and one refused change is not enough.
  assert.doesNotMatch(e.cbRaw(IOP, 'attention').out, /was refused/);
  // Dismissed, it stays down until the session is refused repeatedly again.
  e.cb('signal', 'dismiss', shown[1]!);
  assert.equal(e.cbRaw(IOP, 'tick').status, 2);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /was refused/);
  assert.equal(e.cbRaw(IOP, 'cap', 'iopwork.1', '3').status, 2);
  e.cb('tick');
  assert.match(e.cb('attention'), /fake-author \(author on iopwork\.1\) was refused 2 commands that a session cannot run: callboard tick, callboard cap\./);
  // The session itself sees that one, its own workspace's; another workspace's session does not.
  assert.match(e.cbRaw(IOP, 'attention').out, /was refused/);
  assert.doesNotMatch(e.cbRaw(CUST, 'attention').out, /was refused|iopwork/);
});

test('a session cannot tell from its attention whether a name it was refused exists elsewhere; the developer sees the tries (I466)', (t) => {
  const seen = (outside: string) => {
    const { e } = twoWorkspaces(t);
    const views: string[] = [];
    const look = () => {
      e.cb('tick');
      views.push(e.cbRaw(IOP, 'attention').out, e.cbRaw(IOP, 'attention', '--workspace', 'iop').out);
    };
    for (let i = 0; i < 2; i++) assert.equal(e.cbRaw(IOP, 'status', outside).status, 2);
    look();
    const yours = [e.cb('attention'), e.cb('attention', '--workspace', 'iop')];
    // Mixed with refused changes, which the session's view does count.
    assert.equal(e.cbRaw(IOP, 'tick').status, 2);
    look();
    assert.equal(e.cbRaw(IOP, 'cap', 'iopwork.1', '3').status, 2);
    look();
    yours.push(e.cb('attention'));
    return { views: views.map((v) => v.replace(/ · (just now|\d+ ?\w+ ago)/g, '')), yours };
  };
  const there = seen('custwork.1');
  const nowhere = seen('nosuch.1');
  assert.deepEqual(there.views, nowhere.views);
  assert.match(there.views.at(-1)!, /was refused 2 commands that a session cannot run: callboard tick, callboard cap\./);
  for (const y of there.yours.slice(0, 2)) assert.match(y, /was refused 2 commands that a session cannot run: callboard status\./);
  assert.match(there.yours[2]!, /was refused 4 commands that a session cannot run: callboard status, callboard tick, callboard cap\./);
  assert.equal(there.yours[2]!.match(/was refused/g)!.length, 1, 'one item, not one for each view');
  assert.doesNotMatch(nowhere.yours[0]!, /was refused/);
});

test('a refused read counts by what its arguments name, not by any word in it (I466)', (t) => {
  const { e, custProfile } = twoWorkspaces(t);
  // Names that other words of a command could be taken for.
  e.cb('workspace', 'set', 'show', '--fake', custProfile);
  // Made before workspace set checked a new name.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("INSERT INTO clients (name, fake_profile) VALUES ('Team West', ?)").run(custProfile);
  db.close();
  e.cb('initiative', 'add', '3', '--workspace', 'customer', '--name', 'Three', '--goal', 'g');
  const twice = (r: string[]) => {
    for (let i = 0; i < 2; i++) assert.equal(e.cbRaw(IOP, ...r).status, 2, r.join(' '));
    e.cb('tick');
    return /was refused 2 commands[^]*?callboard signal dismiss (\d+)/.exec(e.cb('attention'))?.[1];
  };
  for (const r of [['config', 'show'], ['handoff', 'show', '3'], ['log', '-n', '3', 'iopwork.1'], ['log', 'show'], ['workspace', 'list', '--initiative', 'show'], ['report', 'show', 'iopwork.1', '--raw']]) {
    assert.equal(twice(r), undefined, r.join(' '));
  }
  for (const r of [['status', '--workspace', 'Team West'], ['status', '--workspace=Team West'], ['lanes', 'show', 'Team West'], ['log', '-n', '3', '3'], ['handoff', 'list', 'custwork.1']]) {
    const id = twice(r);
    assert.ok(id, r.join(' '));
    e.cb('signal', 'dismiss', id);
    advance(e, 1000);
  }
});

test('a refused read of its own workspace, or a general one, is logged and raises no item, however often: refused changes count (I466)', (t) => {
  const { e } = twoWorkspaces(t);
  // What authors ran to learn their own task's settings, and other commands that only read.
  const reads = [
    ['log', 'iopwork.1'], ['log', 'iopwork.1'], ['config'], ['config', 'show'], ['pref'], ['ci'], ['task'], ['workspace', 'list'], ['report', 'show', 'iopwork.1'],
    ['handoff', 'list'], ['delegate', 'list'], ['digest'], ['digest', 'show', '--workspace', 'iop'], ['log', 'iopwork'], ['handoff', 'show', '3'],
    // Names nobody has are nobody's.
    ['log', 'nosuch.1'], ['status', '--workspace', 'nosuch'],
  ];
  for (const r of reads) assert.equal(e.cbRaw(IOP, ...r).status, 2, r.join(' '));
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /was refused/);
  const kinds = rows<{ kind: string; n: number }>(e, "SELECT kind, COUNT(*) AS n FROM events WHERE kind IN ('lane-refused', 'read-refused') GROUP BY kind");
  assert.deepEqual(kinds.map((k) => [k.kind, k.n]), [['read-refused', reads.length]]);
  assert.match(e.cb('log', 'iopwork.1', '-n', '99'), /read-refused .*ran callboard log; refused: log: this is the developer's action/);
  // Two changes still raise it, and name only the changes. A bare command that acts is one.
  assert.equal(e.cbRaw(IOP, 'tick').status, 2);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /was refused/);
  assert.equal(e.cbRaw(IOP, 'config', 'set', 'idle-after', '5').status, 2);
  e.cb('tick');
  assert.match(e.cb('attention'), /was refused 2 commands that a session cannot run: callboard tick, callboard config set\./);
});

test('a refused read counts by every name its refusal judged, however many and behind whatever flag, and the session sees the same for a name nobody has (I466)', (t) => {
  const { e } = twoWorkspaces(t);
  const own = Array.from({ length: 20 }, (_, i) => `iopwork.${i + 1}`);
  const ways = (task: string) => [
    ['status', ...own, task], ['status', '-n', task], ['status', '--repo', task], ['status', '--as', task],
    ['park', 'show', '--as', task], ['docs', 'show', '--repo', task], ['advisor', 'item', '-n', `brief:${task}`], ['report', 'show', '-n', task],
  ];
  const nobody = ways('nosuch.1');
  for (const [i, r] of ways('custwork.1').entries()) {
    const see = (argv: string[]) => {
      const out = [1, 2].map(() => e.cbRaw(IOP, ...argv)).map((x) => [x.status, x.out]);
      e.cb('tick');
      return { out, own: e.cbRaw(IOP, 'attention').out.replace(/\d+[smh] ago/g, 'ago'), dev: /was refused 2 commands[^]*?callboard signal dismiss (\d+)/.exec(e.cb('attention'))?.[1] };
    };
    const unknown = see(nobody[i]!);
    assert.equal(unknown.dev, undefined, nobody[i]!.join(' '));
    const outside = see(r);
    assert.ok(outside.dev, r.join(' '));
    assert.equal(outside.out[0]![0], 2);
    assert.deepEqual([outside.out, outside.own], [unknown.out, unknown.own], r.join(' '));
    e.cb('signal', 'dismiss', outside.dev);
    advance(e, 1000);
  }
});

test('every read says what its argument names, or is listed here as naming no workspace, initiative, task, session, or item (I466)', () => {
  const unnamed: string[] = [];
  for (const [cmd, entry] of Object.entries(LANES)) {
    for (const [sub, spec] of 'subs' in entry ? [...Object.entries(entry.subs), ['', entry.other] as const] : [['', entry] as const]) {
      if ((spec.lane === 'read' || spec.reads) && !spec.names) unnamed.push(`${cmd} ${sub}`.trim());
    }
  }
  assert.deepEqual(unnamed.sort(), [
    // No argument but flags, which are read for every command.
    'advisor briefings', 'advisor memory', 'advisor status', 'agents', 'attention', 'config show', 'delegate list', 'delegated', 'derive list', 'digest list',
    'gc --dry-run', 'help', 'idea list', 'initiative list', 'instruction list', 'journal', 'merge', 'message list', 'pref show', 'private-check', 'resources', 'schedule list',
    'template list', 'tests', 'usage', 'workspace list', 'worknote list', 'writer memory', 'writer status',
    // A record's number, or a schedule's name.
    'digest show', 'handoff show', 'idea show', 'schedule show',
  ].sort());
});

test("two refused reads of another workspace's task, initiative, or workspace raise the item, whichever way it was named (I466)", (t) => {
  const { e } = twoWorkspaces(t);
  const reads = [
    ['log', 'custwork.1'], ['status', '--workspace', 'customer'], ['status', '--workspace=customer'], ['pref', 'show', '--initiative', 'custwork'], ['pref', 'show', '--for', 'custwork.1'],
    ['status', 'custwork.1'], ['advisor', 'item', 'brief:custwork.1'], ['log', 'custwork.1.author'], ['report', 'show', '--task', 'custwork.1'],
    ['advisor', 'consults', 'briefing:custwork.1'], ['advisor', 'consults', 'brief:custwork.1'], ['status', 'iopwork.1', 'custwork.1'],
  ];
  for (const r of reads) {
    assert.equal(e.cbRaw(IOP, ...r).status, 2, r.join(' '));
    e.cb('tick');
    assert.doesNotMatch(e.cb('attention'), /was refused/, `one is not enough: ${r.join(' ')}`);
    assert.equal(e.cbRaw(IOP, ...r).status, 2);
    e.cb('tick');
    const item = /\[signal-rejected\][^]*?was refused 2 commands that a session cannot run: callboard ([a-z-]+)[^]*?callboard signal dismiss (\d+)/.exec(e.cb('attention'));
    assert.equal(item?.[1], r[0], r.join(' '));
    e.cb('signal', 'dismiss', item![2]!);
    advance(e, 1000);
  }
  // One of its own between them does not count toward it.
  e.cbRaw(IOP, 'log', 'custwork.1');
  e.cbRaw(IOP, 'log', 'iopwork.1');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /was refused/);
});

test('pref list is pref show and initiative alone is initiative list, for a session its own workspace\'s; a refused pref names what the session can run (I466)', (t) => {
  const { e } = twoWorkspaces(t);
  assert.equal(e.cbRaw(IOP, 'pref', 'list').out, e.cbRaw(IOP, 'pref', 'show').out);
  assert.equal(e.cb('pref', 'list'), e.cb('pref', 'show'));
  const own = e.cbRaw(IOP, 'pref', 'list', '--for', 'iopwork.1');
  assert.equal(own.status, 0, own.out);
  assert.match(own.out, /check\.full/);
  assert.equal(e.cbRaw(IOP, 'pref', 'list', '--workspace', 'customer').status, 2);
  const mine = e.cbRaw(IOP, 'initiative');
  assert.equal(mine.status, 0, mine.out);
  assert.match(mine.out, /iopwork/);
  assert.doesNotMatch(mine.out, /custwork/);
  assert.match(e.cb('initiative'), /custwork/);
  for (const r of [['pref'], ['pref', 'set', 'notes', 'x']]) {
    assert.match(e.cbRaw(IOP, ...r).out, /What is in effect for your task: callboard pref show --for iopwork\.1/, r.join(' '));
  }
});

test('a session Callboard does not know, or of a closed task, reads nothing and may still signal', (t) => {
  const { e } = twoWorkspaces(t);
  const ghost = { CALLBOARD_PARTICIPANT: 'nosuch.1.author', CALLBOARD_TASK: 'nosuch.1' };
  const r = e.cbRaw(ghost, 'status');
  assert.equal(r.status, 2);
  assert.match(r.out, /^callboard: status: this session is participant nosuch\.1\.author, which Callboard does not know, so it can read nothing from Callboard\. Raise it with: callboard ask --task nosuch\.1/);
  assert.equal(e.cbRaw(ghost, 'ask', '--task', 'nosuch.1', 'who am I?').status, 0);
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop-2');
  e.cb('plan', 'iopwork.2', '--template', 'fakepair');
  e.cb('close', 'iopwork.2', '--abandon', '--reason', 'not needed');
  const closed = { CALLBOARD_PARTICIPANT: 'iopwork.2.author', CALLBOARD_TASK: 'iopwork.2' };
  const c = e.cbRaw(closed, 'attention');
  assert.equal(c.status, 2);
  assert.match(c.out, /this session's task iopwork\.2 is closed, so it can read nothing from Callboard\. Stop here: the developer reopens the task if there is more to do/);
  assert.equal(e.cbRaw(closed, 'ask', '--task', 'iopwork.2', 'still there?').status, 0);
  e.cb('tick');
  // Ingest judges those signals as before: neither task takes them.
  assert.equal(rows(e, 'SELECT 1 FROM questions').length, 0);
  // An unknown participant's refusal raises the item at once.
  assert.match(e.cb('attention'), /a session claiming to be participant nosuch\.1\.author was refused a command that a session cannot run: callboard status/);
});

test('advisor item refused in an advisor\'s lane names the restart that sends the question to a session outside it; any other read there does not (I158)', (t) => {
  const e = setup(t);
  const as = (role: string, ...argv: string[]) => e.cbRaw({ CALLBOARD_PARTICIPANT: `advisor-iop.${role}`, CALLBOARD_TASK: 'advisor-iop', CALLBOARD_LAUNCH: '1', CALLBOARD_LANE: 'iop' }, ...argv);
  const item = as('advisor', 'advisor', 'item', 'idea:I1');
  assert.notEqual(item.status, 0);
  assert.match(item.out, /started in workspace iop's lane/);
  assert.match(item.out, /callboard advisor restart --workspace iop/);
  assert.doesNotMatch(item.out, /Your prompts carry what you need/);
  for (const r of [as('advisor', 'advisor', 'status'), as('author', 'advisor', 'item', 'idea:I1')]) {
    assert.match(r.out, /Your prompts carry what you need/);
    assert.doesNotMatch(r.out, /advisor restart/);
  }
});
