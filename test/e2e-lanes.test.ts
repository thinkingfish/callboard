// Agent lanes: a session Callboard launched reads only its own client, sends
// signals only for its own task, and takes no developer action. The same
// commands from the developer's shell behave as before. Two clients, iop and
// customer; the fake harness in tmux for the prompts test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANES, laneOf } from '../src/cli.ts';
import { AUTHOR_STD, REVIEWER_STD, ROOT, rows, setup, type Cleanup, type Env } from './helpers.ts';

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
  for (const n of names) assert.ok(n === '--help' || n === '-h' || Object.hasOwn(LANES, n), `callboard ${n} has no lane in LANES (src/cli.ts): class it as read, signal, or developer`);
  for (const n of Object.keys(LANES)) assert.ok(n === 'help' || names.includes(n), `LANES names ${n}, which main() does not dispatch`);
});

/** Two clients: iop (initiative iopwork) and customer (initiative custwork, in its own repo). */
function twoClients(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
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
  e.cb('client', 'set', 'iop', '--fake', iopProfile);
  e.cb('client', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--client', 'iop', '--name', 'Iop Work', '--goal', 'iop goal', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--client', 'customer', '--name', 'Customer Initiative', '--goal', 'CUST-GOAL', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust-secret', '--title', 'CUST-TITLE', '--brief', 'CUST-BRIEF');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('pref', 'set', '--client', 'customer', 'notes', 'CUST-PREF');
  e.cb('pref', 'set', '--initiative', 'custwork', 'commit.trailer', 'CUST-TRAILER');
  return { e, custRepo, custProfile, iopProfile };
}

/** Identifiers of customer's work that no iop session may see. */
function customerIds(custRepo: string, custProfile: string): RegExp[] {
  const lit = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [/customer/i, /custwork/, /CUST-/, /cust-secret/, /cust-derived/, lit(custRepo), lit(custProfile)];
}

test('a session of one client sees none of another client\'s identifiers in any read', (t) => {
  const { e, custRepo, custProfile } = twoClients(t);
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
  // Each client's author made one call (as the watcher keeps them; here written directly), with a model named for its client.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, task, model] of [[901, 'iopwork.1', 'claude-opus-5-5'], [902, 'custwork.1', 'CUST-MODEL']] as const) {
    db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'r', '2026-11-30T10:00:00.000Z')").run(n, `${task}.author`);
    db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, ?, '/t.jsonl', 1, '2026-11-30T10:00:00.000Z', ?, 1000, 10)").run(`k${n}`, n, model);
  }
  db.close();
  // The developer's views show both clients, as before.
  assert.match(e.cb('usage', '--by', 'client', '--by', 'model'), /customer[\s\S]*CUST-MODEL/);
  const dev = e.cb('status') + e.cb('attention') + e.cb('derive', 'list');
  for (const id of [/custwork\.1/, /CUST-QUESTION/, /cust-derived/, /iopwork\.1/]) assert.match(dev, id);
  assert.match(e.cb('attention'), /Customer Initiative · custwork\.1[\s\S]*fake-author \(author on custwork\.1\) was refused 2 commands/);
  // An idea of each client: I1 is iop's, I2 customer's.
  e.cb('idea', 'add', 'Iop idea', '--client', 'iop');
  e.cb('idea', 'add', 'CUST-IDEA for later', '--client', 'customer', '--initiative', 'custwork', '--source', 'CUST-SOURCE');

  const reads = [
    ['status'], ['status', '--all'], ['status', '--client', 'iop'], ['attention'], ['attention', '--client=iop'],
    ['derive', 'list'], ['pref', 'show'], ['pref', 'show', '--for', 'iopwork.1'], ['pref', 'show', '--initiative', 'iopwork'],
    ['template', 'list'], ['help'], ['resources'], ['resources', '--client', 'iop'], ['docs', 'show', 'iopwork.1'], ['private-check', '--task', 'iopwork.1'],
    ['journal', '--repo', ROOT], ['delegated'], ['attention', '--delegated'], ['initiative', 'list'], ['initiative', 'list', '--client', 'iop'],
    ['agents'], ['agents', '--all'], ['agents', '--client', 'iop'],
    ['usage'], ['usage', '--by', 'client', '--by', 'model'], ['usage', '--by', 'task', '--client', 'iop', '--json'],
    ['usage', '--rows', 'client,task', '--cols', 'model', '--measure', 'tokens', '--json'], ['usage', '--rows', 'model', '--where', 'harness=fake,claude'],
    ['usage', 'export', '--csv'], ['usage', 'export', '--json', '--turns'], ['usage', '--list-missing', 'pr-guide'],
    ['idea', 'list'], ['idea', 'list', '--all'], ['idea', 'list', '--client', 'iop'], ['idea', 'show', 'I1'],
    ['advisor', 'status'], ['advisor', 'memory'], ['advisor', 'memory', '--log', '--client', 'iop'], ['advisor', 'item', 'idea:I1'],
    ['writer', 'status'], ['writer', 'memory'], ['writer', 'memory', '--log', '--client', 'iop'],
    ['park', 'show', 'iopwork.1'], ['tests'], ['tests', '--client', 'iop'], ['tests', '--json'],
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
  assert.match(e.cbRaw(IOP, 'usage').out, /client iop · by task[\s\S]*\n {2}iopwork\.1 +100% /);
  assert.match(e.cbRaw(IOP, 'usage', 'export', '--csv').out, /\n[^\n]*,iopwork\.1,iopwork,iop,/, 'the export, its own client\'s calls');

  // Naming the other client, its task, or its initiative is refused, as one that does not exist is.
  const scoped = /you can read only your own client's work \(client iop\); leave out --client, or pass --client iop/;
  // idea show names one idea: another client's is refused as one that does not exist.
  for (const r of [['idea', 'show', 'I2'], ['idea', 'show', 'I9']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, new RegExp(`no idea ${r[2]} for client iop; callboard idea list shows them`));
  }
  assert.match(e.cbRaw(IOP, 'idea', 'show', 'I1', '--client', 'customer').out, /you can read only your own client's ideas \(client iop\); leave out --client/);
  // advisor item names what the developer reads: another client's, or one not there, is refused the same way.
  for (const r of [['advisor', 'item', 'idea:I2'], ['advisor', 'item', 'brief:custwork.1'], ['advisor', 'item', 'idea:I9']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own client's items \(client iop\): name one of its briefings, briefs, reports, PR bodies, or ideas/, r.join(' '));
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  for (const r of [['idea', 'list', '--client', 'customer'], ['status', '--client', 'customer'], ['attention', '--client', 'customer'], ['derive', 'list', '--client', 'nosuch'], ['delegated', '--client', 'customer'], ['agents', '--client', 'customer'], ['usage', '--client', 'customer'], ['advisor', 'status', '--client', 'customer'], ['advisor', 'memory', '--client', 'customer'], ['status', '--client', 'iop', '--client', 'customer']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, scoped, r.join(' '));
  }
  // resources keeps its own scoping (viewOf in src/gate.ts), with its own message.
  const res = e.cbRaw(IOP, 'resources', '--client', 'customer');
  assert.equal(res.status, 2);
  assert.match(res.out, /a session Callboard launched sees only its own client's resources; run callboard resources without --client/);
  // docs show names one task: another client's is refused as one that does not exist.
  for (const r of [['docs', 'show', 'custwork.2'], ['docs', 'show', 'nosuch.1']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own client's tasks; for your own, run: callboard docs show iopwork\.1/);
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  // park show, the same: another client's task is refused as one that does not exist.
  for (const r of [['park', 'show', 'custwork.2'], ['park', 'show', 'nosuch.1']]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, /you can read only your own client's tasks; for your own, run: callboard park show iopwork\.1/);
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
  const prefs = /you can read only your own client's preferences; for those in effect for your task, run: callboard pref show --for iopwork\.1/;
  for (const r of [['pref', 'show', '--for', 'custwork.1'], ['pref', 'show', '--for', 'nosuch.1'], ['pref', 'show', '--initiative', 'custwork'], ['pref', 'show', '--client', 'customer'], ['pref', 'show', '--repo', e.repo]]) {
    const got = e.cbRaw(IOP, ...r);
    assert.equal(got.status, 2, r.join(' '));
    assert.match(got.out, prefs, r.join(' '));
    for (const id of ids) assert.doesNotMatch(got.out, id);
  }
});

test('a task that waits for another client\'s task names it only in the developer\'s full view', (t) => {
  const { e, custRepo, custProfile } = twoClients(t);
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop-later', '--title', 'Iop later');
  e.cb('task', 'after', 'iopwork.2', 'custwork.1');
  e.cb('task', 'after', 'iopwork.2', 'iopwork.1');
  const ids = customerIds(custRepo, custProfile);
  const clean = (out: string, what: string) => { for (const id of ids) assert.doesNotMatch(out, id, `${what} shows ${id}:\n${out}`); };
  const waiting = e.cbRaw(IOP, 'status');
  assert.equal(waiting.status, 0, waiting.out);
  clean(waiting.out, 'status from an iop session');
  assert.match(waiting.out, /queued after a task of another client, iopwork\.1/);
  assert.match(waiting.out, /waits for a task of another client, iopwork\.1 to close or merge/);
  clean(e.cb('status', '--client', 'iop'), 'status --client iop');
  // The developer's full view names it.
  assert.match(e.cb('status'), /queued after custwork\.1, iopwork\.1/);
  // Both close: [ready] in the iop views says only that the other client's task is done.
  // iopwork.1's session reads nothing once its task closes, so a session of iopwork.2 reads.
  e.cb('plan', 'iopwork.2', '--template', 'fakepair');
  const later = { CALLBOARD_PARTICIPANT: 'iopwork.2.author', CALLBOARD_TASK: 'iopwork.2' };
  e.cb('close', 'custwork.1', '--abandon', '--reason', 'CUST-REASON');
  e.cb('close', 'iopwork.1', '--abandon', '--reason', 'not needed');
  for (const [what, out] of [['attention from an iop session', e.cbRaw(later, 'attention').out], ['attention --client iop', e.cb('attention', '--client', 'iop')], ['status from an iop session', e.cbRaw(later, 'status').out]] as const) {
    clean(out, what);
  }
  assert.match(e.cbRaw(later, 'status').out, /planned after a task of another client \(done\), iopwork\.1 \(closed as abandoned\), ready, not started/);
  assert.match(e.cbRaw(later, 'attention').out, /\[ready\][\s\S]*Task iopwork\.2 "Iop later" can start now: a task of another client done, iopwork\.1 closed as abandoned\./);
  assert.match(e.cb('attention'), /can start now: custwork\.1 closed as abandoned, iopwork\.1 closed as abandoned\./);
});

test('a session sends signals only for its own task, checked when it runs and again at ingest', (t) => {
  const { e } = twoClients(t);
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
  const { e } = twoClients(t);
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
  ['notify-run'], ['client', 'list'], ['initiative', 'progress', 'iopwork', 'noted'], ['delivery', 'on', 'iopwork'], ['delivery', 'off', 'iopwork'],
  ['task', 'add'], ['template', 'set', 'scratch'], ['pref', 'set', 'notes', 'x'], ['pref', 'unset', 'notes'], ['config', 'show'],
  ['plan', 'show', 'iopwork.1'], ['start'], ['retry', 'nosuch'], ['launch', 'abandon', 'L999'], ['assign'], ['release', 'nosuch'],
  ['answer', 'Q999', 'yes'], ['answered', 'Q999'], ['verdict'], ['cap', 'iopwork.1', '9'], ['ack', 'iopwork.1'], ['close'],
  ['reopen', 'iopwork.1'], ['handoff', 'list'], ['signal', 'dismiss', '999'], ['console', '--port', 'none'], ['probe', 'nosuch'],
  ['log', 'iopwork.1'], ['report', 'show', 'iopwork.1'], ['relay', 'show', 'iopwork.1'], ['relay', 'done', 'iopwork.1', 'x'],
  ['shadow', 'prompt', 'iopwork.1'], ['shadow', 'relayed', 'iopwork.1', 'x'], ['tick'], ['watch', '--port', '1'],
  ['derive', 'accept', 'D999'], ['derive', 'reject', 'D999'], ['cleanup', 'session', 'not-a-session'],
  ['start', 'nosuch', '--force'], ['retry', 'nosuch', '--force'], ['docs', 'helped', 'iopwork.1', 'yes'], ['docs', 'readers', 'iopwork.1'],
  ['pr', 'seen', 'iopwork.1'], ['pr', 'retry', 'iopwork.1'], ['pr', 'restore', 'iopwork.1'], ['pr', 'keep', 'iopwork.1'], ['private-name', 'dismiss', 'iopwork.1'],
  ['delegate', 'list'], ['delegate', 'rm', 'nosuch'], ['delegated', 'take', 'iopwork.1'], ['note', 'iopwork.1', 'x'], ['say', 'nosuch', 'x'], ['typing', 'nosuch'],
  ['idea', 'done', 'I999'], ['park', 'nosuch'], ['resume', 'nosuch'], ['lanes', 'show', 'iop'],
  ['advisor', 'restart', '--client', 'nosuch'], ['briefing', 'show', 'iopwork.1'], ['briefing', 'skip', 'iopwork.1'],
  ['advisor', 'consult', 'idea:I999', 'x'], ['advisor', 'consults', 'idea:I999'], ['advisor', 'check', 'Q999'], ['briefing', 'read', 'iopwork.1'],
  ['writer', 'restart', '--client', 'nosuch'], ['tests', 'first', 'nosuch'],
];

test('each developer command is refused from a session and works from the developer\'s shell', (t) => {
  const { e } = twoClients(t);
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
    assert.doesNotMatch(got.out, /developer's action|own task|own client/, `${r.join(' ')} from the developer's shell: ${got.out}`);
  }
  assert.deepEqual(rows<{ cap: number }>(e, "SELECT cap FROM tasks WHERE id = 'iopwork.1'").map((x) => x.cap), [9]);
  assert.match(e.cb('status'), /iopwork[\s\S]*custwork/);
  // An unknown command is unknown to a session too, and is not counted as a refusal.
  assert.match(e.cbRaw(IOP, 'frobnicate').out, /unknown command "frobnicate"; run callboard help/);
});

test('refusals are logged, and repeated ones from one session raise an attention item in its client\'s views', (t) => {
  const { e } = twoClients(t);
  assert.equal(e.cbRaw(IOP, 'delivery', 'on', 'iopwork').status, 2);
  e.cb('tick');
  const events = () => rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'lane-refused' AND participant_id = 'iopwork.1.author'").map((x) => x.detail);
  assert.deepEqual(events(), ["fake-author (author on iopwork.1) ran callboard delivery on; refused: delivery on: this is the developer's action; raise it with callboard ask --task iopwork.1 \"<what you need and why>\" instead"]);
  assert.doesNotMatch(e.cb('attention'), /was refused/, 'one refusal is logged, not raised');
  assert.equal(e.cbRaw(IOP, 'status', '--client', 'customer').status, 2);
  e.cb('tick');
  const item = /Iop Work · iopwork\.1[^\n]*\n\s+fake-author \(author on iopwork\.1\) was refused 2 commands that a session cannot run: callboard delivery on, callboard status\. A session reads only its own client's work and sends signals only for its own task\.[^\n]*\n\s+→ callboard signal dismiss (\d+)/;
  const shown = item.exec(e.cb('attention'));
  assert.ok(shown, e.cb('attention'));
  assert.match(e.cb('attention', '--client', 'iop'), item);
  assert.doesNotMatch(e.cb('attention', '--client', 'customer'), /was refused/);
  // The session itself sees its own client's item; another client's session does not.
  assert.match(e.cbRaw(IOP, 'attention').out, /was refused/);
  assert.doesNotMatch(e.cbRaw(CUST, 'attention').out, /was refused|iopwork/);
  // Dismissed, it stays down until the session is refused repeatedly again.
  e.cb('signal', 'dismiss', shown[1]!);
  assert.equal(e.cbRaw(IOP, 'tick').status, 2);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /was refused/);
  assert.equal(e.cbRaw(IOP, 'cap', 'iopwork.1', '3').status, 2);
  e.cb('tick');
  assert.match(e.cb('attention'), /fake-author \(author on iopwork\.1\) was refused 2 commands that a session cannot run: callboard tick, callboard cap\./);
});

test('a session Callboard does not know, or of a closed task, reads nothing and may still signal', (t) => {
  const { e } = twoClients(t);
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

/** Every prompt the fake harness recorded under a profile. */
function prompts(profile: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.jsonl')) {
        for (const l of readFileSync(p, 'utf8').split('\n').filter(Boolean)) out.push((JSON.parse(l) as { prompt: string }).prompt);
      }
    }
  };
  walk(join(profile, 'projects'));
  return out;
}

test('briefings and prompts to one client\'s sessions never mention another client', async (t) => {
  const { e, custRepo, custProfile, iopProfile } = twoClients(t);
  assert.equal(e.cbRaw(CUST, 'ask', '--task', 'custwork.1', 'CUST-QUESTION?').status, 0);
  e.cb('delivery', 'on', 'iopwork');
  e.cb('start', 'iopwork.1');
  await e.tickUntil('convergence of iopwork.1', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = 'iopwork.1' AND next = 'converged'").length > 0);
  const got = prompts(iopProfile);
  assert.ok(got.filter((p) => /^\[callboard launch L\d+\]\nYou are the/.test(p)).length === 2, 'both briefings were recorded');
  assert.ok(got.some((p) => p.startsWith('[callboard handoff H')), 'handoff prompts were recorded');
  for (const p of got) for (const id of customerIds(custRepo, custProfile)) assert.doesNotMatch(p, id);
  // What Callboard stored as sent says the same.
  for (const h of rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE task_id = 'iopwork.1'")) {
    for (const id of customerIds(custRepo, custProfile)) assert.doesNotMatch(h.prompt, id);
  }
});
