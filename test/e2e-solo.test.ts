// Solo tasks with the fake harness: one worker, no review, no bridge. It
// signals done with a report, or asks the developer first, and is closed.
// A worker that could not do the chore reports a no-go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { run } from '../src/store.ts';
import { ROOT, agentDid, atPrompt, basicInitiative, rows, setup, waitFor, waitForScreen, type Env } from './helpers.ts';


interface P { id: string; status: string; state: string; adapter_ref: string | null; worktree: string }
const part = (e: Env, id: string) => rows<P>(e, 'SELECT * FROM participants WHERE id = ?', id)[0]!;
const lastNext = (e: Env, task: string) => rows<{ next: string }>(e, 'SELECT next FROM predictions WHERE task_id = ? ORDER BY id DESC LIMIT 1', task)[0]?.next;

const REPORT = 'Rebuilt skills-mcp from origin/main and installed it.\n\nVerified: the installed binary prints the new version.\nNot done: running servers were left alone; sessions pick it up when they restart.\n';
const NOGO = '# Could not build skills-mcp: cargo build fails on origin/main.\n\nMechanism: run: cargo build fails with E0433 in src/catalog.rs.\nReopens when: origin/main builds.\n';

/** A git repo with no review bridge. */
function plainRepo(e: Env): string {
  const repo = join(e.dir, 'plain');
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'README.md'), 'skills\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  return repo;
}

/** An initiative with a solo task in a repo without the bridge. */
function soloTask(e: Env, prof: string, notify?: string): { task: string; repo: string } {
  const repo = plainRepo(e);
  e.cb('workspace', 'set', 'acme', '--fake', prof);
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Ops', '--repo', repo);
  if (notify) e.cb('config', 'set', 'notify-command', notify);
  const added = e.cb('task', 'add', 'ops', '--repo', repo, '--branch', 'chore/refresh', '--title', 'Refresh skills', '--brief', 'Build from main and install.');
  assert.match(added, /review bridge not installed, so plan it with a solo template, or install the bridge for a template with a reviewer/);
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  return { task: 'ops.1', repo };
}

/**
 * report show in a terminal (a tmux pane 60 columns wide): the report
 * rendered and wrapped, no rules of dashes; through $PAGER when taller than
 * the pane, with the styles as escapes for the pager to show.
 */
async function renderedInATerminal(e: Env, task: string): Promise<void> {
  // Styled unless noColor: the developer's own NO_COLOR, inherited through e.env, is not the test's.
  const show = (name: string, rows: number, noColor = false): { screen: string; paged: string } => {
    const paged = join(e.dir, `${name}.paged`);
    const script = join(e.dir, `${name}.sh`);
    const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
    const env: NodeJS.ProcessEnv = { ...e.env, PAGER: `cat > ${q(paged)}`, NO_COLOR: noColor ? '1' : undefined };
    const exports = Object.entries(env).filter(([k, v]) => /^\w+$/.test(k) && v !== undefined).map(([k, v]) => `export ${k}=${q(v!)}`);
    writeFileSync(script, ['#!/bin/sh', 'unset NO_COLOR', ...exports, `${q(join(ROOT, 'bin', 'callboard'))} report show ${task}`, `echo ${name}-shown`, 'exec cat', ''].join('\n'), { mode: 0o755 });
    e.tmux('new-session', '-d', '-s', name, '-x', '60', '-y', String(rows), script);
    return { screen: name, paged };
  };
  const tall = show('tty-tall', 40);
  const screen = await waitForScreen(e, tall.screen, 'report show in a terminal', (s) => s.includes('tty-tall-shown'));
  e.tmux('kill-session', '-t', `=${tall.screen}`);
  assert.ok(!existsSync(tall.paged), 'it fits: no pager');
  const lines = screen.split('\n');
  const rule = lines.indexOf('─'.repeat(60));
  assert.ok(rule > 0, 'a rule across the terminal under the header');
  // The header wraps at 60 columns: another day's time, with its date, starts its second line.
  assert.match(lines.slice(0, rule).join(' '), /^Report R1 on ops\.1 Refresh skills from fake-worker, (?:\d{4}-\d\d-\d\d )?\d\d:\d\d;/);
  assert.doesNotMatch(screen, /^-----$/m);
  // Wrapped to 60 columns at spaces; each line of the report's paragraph starts a line.
  assert.ok(lines.includes('Verified: the installed binary prints the new version.'));
  assert.ok(lines.includes('Not done: running servers were left alone; sessions pick it'));
  assert.ok(lines.includes('up when they restart.'));

  const short = show('tty-short', 8);
  await waitForScreen(e, short.screen, 'report show in a short terminal', (s) => s.includes('tty-short-shown'));
  e.tmux('kill-session', '-t', `=${short.screen}`);
  const paged = readFileSync(short.paged, 'utf8');
  assert.match(paged, /^\x1b\[2mReport R1 on ops\.1/);
  assert.ok(paged.includes('\x1b[2m'), 'the styles go to the pager as escapes');
  assert.ok(paged.includes('Not done: running servers were left alone; sessions pick it\nup when they restart.'));

  // With NO_COLOR set: the same lines, with no style escapes.
  const plain = show('tty-plain', 8, true);
  await waitForScreen(e, plain.screen, 'report show with NO_COLOR', (s) => s.includes('tty-plain-shown'));
  e.tmux('kill-session', '-t', `=${plain.screen}`);
  const unstyled = readFileSync(plain.paged, 'utf8');
  assert.ok(!unstyled.includes('\x1b['), 'no escapes');
  assert.equal(unstyled, paged.replace(/\x1b\[[0-9;]*m/g, ''));
}

test('template list shows pair and solo with their roles; template set takes one shape', (t) => {
  const e = setup(t);
  const list = e.cb('template', 'list');
  assert.match(list, /^pair\s+pair\s+author claude, reviewer codex\s+\(built in\)$/m);
  assert.match(list, /^solo\s+solo\s+worker claude\s+\(built in\)$/m);
  assert.match(e.cb('template', 'set', 'fakesolo', '--worker', 'fake', '--worker-model', 'small'), /template fakesolo saved \(solo\): worker fake \(model small\)/);
  assert.match(e.cb('template', 'list'), /^fakesolo\s+solo\s+worker fake \(model small\)$/m);
  const mixed = e.cbRaw({}, 'template', 'set', 'x', '--worker', 'fake', '--author', 'fake');
  assert.equal(mixed.status, 2);
  assert.match(mixed.out, /either a worker or an author and a reviewer/);
  assert.match(e.cbRaw({}, 'template', 'set', 'solo', '--author', 'fake', '--reviewer', 'fake').out, /solo is built in as a solo template/);
});

test('a solo task needs no bridge: the worker signals done without --outcome, the developer reads the report, and close ends it', async (t) => {
  const e = setup(t);
  const log = join(e.dir, 'notified.log');
  const notify = join(e.dir, 'notify.sh');
  writeFileSync(notify, `#!/bin/sh\nprintf '%s\\t%s\\n' "$CALLBOARD_NOTIFY_KIND" "$CALLBOARD_NOTIFY_TEXT" >> '${log}'\n`, { mode: 0o755 });
  const prof = e.profile('acme', { worker: [{ match: 'You are the worker', do: [{ say: 'built and installed' }, { done: REPORT }] }] });
  const { task, repo } = soloTask(e, prof, notify);
  const plan = e.cb('plan', task, '--template', 'fakesolo');
  assert.match(plan, /WORKER {2}ops\.1\.worker {2}\[planned\]/);
  assert.match(plan, /worktree {9}.*\/plain\/\.callboard-worktrees\/chore-refresh-worker/);
  assert.doesNotMatch(plan, /AUTHOR|REVIEWER|warning:/);
  e.cb('delivery', 'on', 'ops');
  e.cb('start', task);

  await e.tickUntil("the task's next step to be finished", () => lastNext(e, task) === 'finished');
  assert.deepEqual(rows<{ next: string }>(e, 'SELECT next FROM predictions WHERE task_id = ? ORDER BY id', task).map((r) => r.next), ['worker', 'finished']);
  assert.equal(rows(e, 'SELECT 1 FROM handoffs').length, 0, 'no review prompt is ever sent');
  assert.ok(!existsSync(join(repo, '.git', 'review-feedback')), 'no review thread');

  const status = e.cb('status');
  assert.match(status, /ops\.1 {2}Refresh skills {2}\(plain, branch chore\/refresh, template fakesolo\)/);
  assert.match(status, /Stage {3}solo: finished, report R1/);
  assert.match(status, /worker {3}fake-worker .*\n {13}finished: signalled done, report R1 \(callboard report show ops\.1\)/);
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM reports')[0]!.outcome, 'done', 'done without --outcome records done');

  const att = e.cb('attention');
  assert.match(att, /\[finished\] Ops · ops\.1/);
  // The report's first line only.
  assert.match(att, /Task ops\.1 "Refresh skills" finished: fake-worker signalled done\. Report R1: Rebuilt skills-mcp from origin\/main and installed it\.\n/);
  assert.match(att, /→ read it in the console, where a on this \[finished\] item opens it with Acknowledge and Close the task\n {5}or in a terminal: callboard report show ops\.1\n {5}then callboard ack ops\.1 or callboard close ops\.1/);
  e.cb('tick');
  await waitFor('the [finished] push', () => existsSync(log) && /^finished\t/m.test(readFileSync(log, 'utf8')), { env: e });
  assert.match(readFileSync(log, 'utf8'), /^finished\t\[finished\] ops\.1 [^:\n]+: Task ops\.1 "Refresh skills" finished: fake-worker signalled done\. Report R1: Rebuilt/m);

  const shown = e.cb('report', 'show', task);
  assert.match(shown, /^Report R1 on ops\.1 Refresh skills from fake-worker, (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; outcome done; not acknowledged yet\n-----\n/);
  assert.ok(shown.includes(REPORT.trimEnd()), 'the full report');
  // Piped, as here, or with --raw: the Markdown as written, so scripts and agents keep the source.
  assert.equal(e.cb('report', 'show', task, '--raw'), shown);
  await renderedInATerminal(e, task);

  // A finished task cannot be abandoned; close ends it and acknowledges the report.
  assert.match(e.cbRaw({}, 'close', task, '--abandon', '--reason', 'x').out, /ops\.1 finished \(report R1\); close it without --abandon/);
  await waitForScreen(e, part(e, `${task}.worker`).adapter_ref!, 'the worker at its prompt', atPrompt);
  const worktree = part(e, `${task}.worker`).worktree;
  // Bound to a report (as the console's dialog binds it): refused for one that is not the task's latest, and nothing changes.
  const wrong = e.cbRaw({}, 'ack', task, '--report', 'R2');
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /ops\.1 has no report R2; nothing acknowledged/);
  assert.match(e.cbRaw({}, 'close', task, '--report', 'R2').out, /ops\.1 has no report R2; nothing closed/);
  assert.match(e.cb('report', 'show', task), /not acknowledged yet/);
  const out = e.cb('close', task, '--report', 'R1');
  assert.match(out, /ops\.1 closed as finished \(report R1 acknowledged\)/);
  assert.match(out, /ops\.1\.worker \(fake-worker, fake, [^)]*\): \/exit typed; SessionEnd hook/);
  assert.match(out, new RegExp(`worktree ${worktree}: removed \\(clean; [0-9a-f]{10} is merged into main\\)`));
  assert.equal(e.sessions().length, 0);
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM tasks WHERE id = ?', task)[0]!.outcome, 'finished');
  assert.match(e.cb('report', 'show', task), /acknowledged at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d by callboard close/);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});

test('a solo worker asks, gets the answer, then finishes; ack clears the item', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    worker: [
      { match: 'You are the worker', do: [{ ask: 'Install into ~/.local/bin over the running binary?' }] },
      { match: 'answered your question', do: [{ done: 'Installed into ~/.local/bin as you said.\n' }] },
    ],
  });
  const { task } = soloTask(e, prof);
  e.cb('plan', task, '--template', 'fakesolo');
  e.cb('delivery', 'on', 'ops');
  e.cb('start', task);

  await e.tickUntil("the task's next step to be waiting-on-yao", () => lastNext(e, task) === 'waiting-on-yao');
  const att = e.cb('attention');
  assert.match(att, /\[decision\] Ops · ops\.1/);
  assert.match(att, /Q1 from fake-worker, blocking task ops\.1 "Refresh skills":\n\n {3}Install into ~\/\.local\/bin over the running binary\?/);
  assert.match(e.cb('status'), /worker {3}fake-worker .*\n {13}waiting on the developer: Q1/);
  await waitForScreen(e, part(e, `${task}.worker`).adapter_ref!, 'the worker at its prompt', atPrompt);
  e.cb('answer', 'Q1', 'Yes; leave the running servers alone.');

  await e.tickUntil("the task's next step to be finished", () => lastNext(e, task) === 'finished');
  assert.deepEqual(rows<{ kind: string; status: string }>(e, 'SELECT kind, status FROM handoffs').map((h) => `${h.kind} ${h.status}`), ['answer sent']);
  assert.match(e.cb('attention'), /\[finished\] Ops · ops\.1[^\n]*\n {3}Task ops\.1 "Refresh skills" finished: fake-worker signalled done after 1 question to you\. Report R1: Installed into ~\/\.local\/bin as you said\./);
  assert.match(e.cb('ack', task, '--report', 'R1'), /ops\.1: report R1 acknowledged; the task stays open until: callboard close ops\.1/);
  assert.match(e.cb('ack', task), /report R1 was already acknowledged at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d by callboard ack/);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
  // close types /exit only into a session at rest: the worker's turn that signalled done has ended.
  await waitFor('the worker to end its turn on the answer', () => agentDid(prof, 'turn-end', { role: 'worker', detail: 'answered your question' }) === 1, { env: e });
  assert.match(e.cb('close', '--all', '--yes'), /ops\.1 {2}Refresh skills: finished \(report R1\)[\s\S]*ops\.1 closed as finished/);
});

test('a worker that could not do the chore reports a no-go: attention shows [no-go] with the first line, and close records no-go', async (t) => {
  const e = setup(t);
  const log = join(e.dir, 'notified.log');
  const notify = join(e.dir, 'notify.sh');
  writeFileSync(notify, `#!/bin/sh\nprintf '%s\\t%s\\n' "$CALLBOARD_NOTIFY_KIND" "$CALLBOARD_NOTIFY_TEXT" >> '${log}'\n`, { mode: 0o755 });
  const prof = e.profile('acme', { worker: [{ match: 'You are the worker', do: [{ say: 'the build fails' }, { done: NOGO, outcome: 'no-go' }] }] });
  const { task } = soloTask(e, prof, notify);
  e.cb('plan', task, '--template', 'fakesolo');
  e.cb('delivery', 'on', 'ops');
  e.cb('start', task);

  await e.tickUntil("the task's next step to be finished", () => lastNext(e, task) === 'finished');
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM reports')[0]!.outcome, 'no-go');
  const status = e.cb('status');
  assert.match(status, /Stage {3}solo: no-go, report R1/);
  assert.match(status, /worker {3}fake-worker .*\n {13}no-go: could not do the chore, report R1 \(callboard report show ops\.1\)/);

  const att = e.cb('attention');
  assert.match(att, /\[no-go\] Ops · ops\.1[^\n]*\n {3}Task ops\.1 "Refresh skills" is a no-go: fake-worker could not do the chore\. Report R1: Could not build skills-mcp: cargo build fails on origin\/main\.\n/);
  assert.doesNotMatch(att, /\[finished\]/);
  assert.match(att, /→ read it in the console, where a on this \[no-go\] item opens it with Acknowledge and Close the task\n {5}or in a terminal: callboard report show ops\.1\n {5}then callboard ack ops\.1 or callboard close ops\.1/);
  e.cb('tick');
  await waitFor('the [no-go] push', () => existsSync(log) && /^no-go\t/m.test(readFileSync(log, 'utf8')), { env: e });
  assert.match(readFileSync(log, 'utf8'), /^no-go\t\[no-go\] ops\.1 [^:\n]+: Task ops\.1 "Refresh skills" is a no-go: /m);
  assert.match(e.cb('report', 'show', task), /; outcome no-go; not acknowledged yet\n-----\n# Could not build skills-mcp/);

  // A no-go is how the task ended: close takes it without --abandon and records it.
  assert.match(e.cbRaw({}, 'close', task, '--abandon', '--reason', 'x').out, /ops\.1 no-go \(report R1\); close it without --abandon/);
  await waitForScreen(e, part(e, `${task}.worker`).adapter_ref!, 'the worker at its prompt', atPrompt);
  assert.match(e.cb('close', '--all', '--yes'), /ops\.1 {2}Refresh skills: no-go \(report R1\)[\s\S]*ops\.1 closed as no-go \(report R1 acknowledged\)/);
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM tasks WHERE id = ?', task)[0]!.outcome, 'no-go');
  assert.match(e.cb('status', '--all'), /Closed {2}no-go /);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});

test('done is refused unless the task\'s worker sends a report; submit is refused for a solo task; the shape is fixed once a session starts', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme');
  const pair = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'chore/x', '--title', 'Chore');
  const solo = 'demo.2';
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');

  // Planned as a pair first: re-planning as solo replaces the planned author and reviewer.
  e.cb('plan', solo, '--template', 'fakepair');
  const replanned = e.cb('plan', solo, '--template', 'fakesolo');
  assert.match(replanned, /WORKER {2}demo\.2\.worker/);
  assert.deepEqual(rows<{ role: string }>(e, 'SELECT role FROM participants WHERE task_id = ?', solo).map((r) => r.role), ['worker']);
  assert.match(e.cbRaw({}, 'plan', solo, '--template', 'fakesolo', '--role', 'author').out, /template fakesolo has no author; its roles: worker/);
  assert.match(e.cbRaw({}, 'plan', solo, '--template', 'fakesolo', '--swap').out, /--swap exchanges the author and the reviewer/);
  assert.match(e.cbRaw({}, 'assign', solo, '--role', 'author', '--agent', 'x', '--harness', 'fake', '--profile', prof).out, /demo\.2 is a solo task/);
  e.cb('plan', pair, '--template', 'fakepair');

  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'did it\n');
  e.cb('done', '--task', solo, '--note-file', report, '--as', 'fake-author'); // demo.1's author
  e.cb('done', '--task', solo, '--note-file', report); // no sender
  e.cb('done', '--task', pair, '--note-file', report, '--as', 'fake-author'); // not a solo task
  e.cb('submit', '--task', solo, '--revision', 'HEAD', '--as', 'fake-worker');
  writeFileSync(report, '  \n');
  const empty = e.cbRaw({}, 'done', '--task', solo, '--note-file', report);
  assert.equal(empty.status, 2);
  assert.match(empty.out, /the report is empty/);
  const badOutcome = e.cbRaw({}, 'done', '--task', solo, '--outcome', 'failed', '--note-file', report);
  assert.equal(badOutcome.status, 2);
  assert.match(badOutcome.out, /--outcome is done or no-go, not "failed"/);
  writeFileSync(report, 'x'.repeat(64 * 1024 + 1));
  assert.match(e.cbRaw({}, 'done', '--task', solo, '--note-file', report).out, /the report is 65537 bytes; the limit is 65536/);
  e.cb('tick');
  const reasons = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);
  assert.deepEqual(reasons, [
    'done for demo.2 came from demo.1.author, which is not that task\'s worker',
    'done for demo.2 must come from that task\'s worker (pass --as <name>)',
    'done for demo.1 came from demo.1.author, which is not that task\'s worker',
    'submit for demo.2, which is a solo task: nobody reviews it; its worker signals callboard done',
  ]);
  assert.equal(rows(e, 'SELECT 1 FROM reports').length, 0);

  // Once a session has started, the task keeps its shape.
  e.cb('start', solo);
  await e.tickUntil('the session running', () => part(e, `${solo}.worker`).status === 'running');
  const refused = e.cbRaw({}, 'plan', solo, '--template', 'fakepair');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /demo\.2 already has demo\.2\.worker \(running\), which a pair template has no role for; a task keeps its shape once a session has started/);
  assert.match(e.cbRaw({}, 'close', solo).out, /refused: demo\.2 has not finished; to close it anyway: callboard close demo\.2 --abandon/);
});

test('a worker never launches into a path that is not its own worktree; a retry reuses its own', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  const add = (branch: string) => e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', branch);
  for (const b of ['chore/x', 'chore-x-later', 'chore/y', 'chore/z', 'chore/w']) add(b);
  // As a task added before task add refused a branch that shares another's directories.
  const old = openDb(join(e.home, 'callboard.db'));
  run(old, "UPDATE tasks SET branch = 'chore-x' WHERE id = 'demo.3'");
  old.close();
  for (const t of ['demo.2', 'demo.3', 'demo.4', 'demo.5', 'demo.6']) e.cb('plan', t, '--template', 'fakesolo');
  const own = part(e, 'demo.2.worker').worktree;
  assert.equal(part(e, 'demo.3.worker').worktree, own, 'chore/x and chore-x map to the same path');
  e.cb('start', 'demo.2');
  await e.tickUntil('the session running', () => part(e, 'demo.2.worker').status === 'running');

  // Another task's worktree, a foreign checkout, a plain directory, and the
  // developer's own checkout of the task branch at the planned path.
  e.git('worktree', 'add', '-q', '-b', 'somebody-else', part(e, 'demo.4.worker').worktree);
  mkdirSync(part(e, 'demo.5.worker').worktree, { recursive: true });
  const devs = part(e, 'demo.6.worker').worktree;
  e.git('worktree', 'add', '-q', '-b', 'chore/w', devs, 'main');
  writeFileSync(join(devs, 'developer-notes.txt'), 'mine\n');
  const blocked = (t: string) => e.cb('start', t);
  assert.match(blocked('demo.3'), new RegExp(`demo\\.3\\.worker: blocked: worktree ${own}: the path already exists and has branch chore/x checked out, not chore-x; a worker works only in a worktree of its own on chore-x`));
  assert.match(blocked('demo.4'), /demo\.4\.worker: blocked: worktree \S+chore-y-worker: the path already exists and has branch somebody-else checked out, not chore\/y/);
  assert.match(blocked('demo.5'), /demo\.5\.worker: blocked: worktree \S+chore-z-worker: the path already exists and is not a worktree of /);
  assert.match(blocked('demo.6'), /demo\.6\.worker: blocked: worktree \S+chore-w-worker: the path already exists and has chore\/w checked out, but Callboard did not create it for demo\.6\.worker/);
  assert.equal(readFileSync(join(devs, 'developer-notes.txt'), 'utf8'), 'mine\n', "the developer's checkout is untouched");
  assert.equal(rows(e, "SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id IN ('demo.3', 'demo.4', 'demo.5', 'demo.6')").length, 0, 'nothing launched');
  assert.equal(e.sessions().length, 1);

  // Its own worktree, from an earlier launch, is reused.
  e.cb('launch', 'abandon', 'L1');
  assert.match(e.cb('retry', 'demo.2.worker'), /demo\.2\.worker: started/);
  await e.tickUntil('the session running', () => part(e, 'demo.2.worker').status === 'running');
  assert.equal(rows<{ worktree_created: number }>(e, "SELECT worktree_created FROM participants WHERE id = 'demo.2.worker'")[0]!.worktree_created, 1);
});
