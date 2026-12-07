import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { bridgeVersion, commonDir, parseThreadList, readPosition, readThread, readThreadCommand, readThreadCounts, threadPass, threadSignature } from '../src/core/thread.ts';
import { countReads, settle } from './thread-reads.ts';
import { tempDir, type Cleanup } from './helpers.ts';

const INSTALL = resolve(import.meta.dirname, '../bridge/install.sh');

export function makeRepo(t: Cleanup): string {
  const dir = tempDir(t);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 'T');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  g('checkout', '-qb', 'feat/x');
  execFileSync('bash', [INSTALL], { cwd: dir, stdio: 'pipe' });
  return dir;
}

test('reads rounds with verdicts and keeps read positions', (t) => {
  const repo = makeRepo(t);
  assert.equal(bridgeVersion(repo), 4);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. a.txt:1 bad\n\n--- 009-fake-abcd ---\nnot a marker');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  const rounds = readThread(repo, 'feat/x');
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0]!.verdict, 'findings');
  assert.equal(rounds[0]!.agent, 'codex-reviewer');
  assert.match(rounds[0]!.body, /not a marker/);
  assert.equal(rounds[1]!.repliesTo, 1);
  assert.equal(rounds[1]!.verdict, null);
  // Writing round 2 moved the author's cursor to 2; the reviewer's is at 1.
  assert.equal(readPosition(repo, 'feat/x', 'claude-author', rounds), 2);
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', rounds), 1);
  // Reading again with peek must not move anyone.
  readThread(repo, 'feat/x');
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', rounds), 1);
  // Hashes are stable.
  assert.equal(readThread(repo, 'feat/x')[0]!.hash, rounds[0]!.hash);
});

test('counts each thread\'s rounds from the bridge\'s list, by slug, without moving a read position', (t) => {
  const entries = (r: Record<string, number | null> | null) => (r ? Object.entries(r) : null);
  assert.deepEqual(entries(parseThreadList('no threads yet\n')), []);
  assert.deepEqual(entries(parseThreadList('feat-x — 1 round, 0 unread\nmain — 12 rounds, 3 unread\n')), [['feat-x', 1], ['main', 12]]);
  // A branch may carry any name, an Object.prototype member's included.
  const odd = parseThreadList('__proto__ — 2 rounds, 0 unread\n');
  assert.deepEqual(entries(odd), [['__proto__', 2]]);
  assert.equal(Object.hasOwn(odd, 'constructor'), false);
  // It survives the spool: JSON.parse makes __proto__ an own key again.
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(odd)) as object, '__proto__'), true);
  const repo = makeRepo(t);
  assert.deepEqual(entries(readThreadCounts(repo)), []);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. a.txt:1 bad');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  assert.deepEqual(entries(readThreadCounts(repo)), [['feat-x', 2]]);
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', readThread(repo, 'feat/x')), 1);
  // Without the bridge there is nothing to count.
  assert.equal(readThreadCounts(tempDir(t)), null);
});

test('reading the round files gives what the bridge\'s command prints, for every body it can hold', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n--- 002-claude-author-abcd ---\n---\nround: 2\nnot a round');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'trailing blank lines\n\n\n');
  note('--as', 'codex-reviewer', '--role', 'reviewer', '-m', '---\nbody that opens like a header\n---');
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--replies-to', '3', '-m', '  indented\n\ttabbed \n');
  const direct = readThread(repo, 'feat/x');
  assert.equal(direct.length, 4);
  // The bridge's printout splits round 1 at the marker its body holds; the files do not.
  assert.deepEqual(direct.slice(1), readThreadCommand(repo, 'feat/x').slice(-3));
  assert.match(direct[0]!.body, /round: 2\nnot a round$/);
  // Counts and read positions agree with --list, from the cursors.
  assert.deepEqual(Object.entries(readThreadCounts(repo)!), [['feat-x', 4]]);
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', direct), 4);
  assert.equal(readPosition(repo, 'feat/x', 'claude-author', direct), 2);
  assert.equal(readPosition(repo, 'feat/x', 'nobody', direct), 0);
});

test('a thread is read again only when a round file changes, and never through git', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'two');
  readThread(repo, 'feat/x');
  settle(repo);
  const reads = countReads(t);
  const first = readThread(repo, 'feat/x');
  assert.equal(reads.roundFiles(), 2, 'the settled files are read once');
  assert.equal(reads.git(), 0, 'the repository\'s common dir is known: no git');
  readThread(repo, 'feat/x');
  bridgeVersion(repo);
  assert.equal(reads.roundFiles(), 2, 'nothing changed: nothing read');
  assert.equal(reads.git(), 0);
  const sig = threadSignature(repo, 'feat/x');
  assert.ok(sig);

  // A caller changing its copy changes nobody else's.
  first[0]!.verdict = 'converged';
  assert.equal(readThread(repo, 'feat/x')[0]!.verdict, 'findings');

  // A new round: read again, and while its file is new, read each time (its stamp may not show a same-size rewrite yet).
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--replies-to', '2', '-m', 'three');
  assert.equal(threadSignature(repo, 'feat/x'), null);
  reads.reset();
  assert.equal(readThread(repo, 'feat/x').length, 3);
  readThread(repo, 'feat/x');
  assert.equal(reads.roundFiles(), 6);
  settle(repo);
  reads.reset();
  readThread(repo, 'feat/x');
  readThread(repo, 'feat/x');
  assert.equal(reads.roundFiles(), 3);
  assert.notEqual(threadSignature(repo, 'feat/x'), sig);

  // A rewrite of the same size, its modification time put back: the change time still moves.
  const dir = join(repo, '.git', 'review-feedback', 'threads', 'feat-x');
  const file = join(dir, readdirSync(dir).find((f) => f.startsWith('003-'))!);
  const text = readThread(repo, 'feat/x')[2]!;
  writeFileSync(file, execFileSync('cat', [file], { encoding: 'utf8' }).replace('three', 'THREE'));
  settle(repo);
  const after = readThread(repo, 'feat/x')[2]!;
  assert.equal(after.body, 'THREE');
  assert.notEqual(after.hash, text.hash);

  // A format Callboard does not read directly goes through the bridge's command.
  writeFileSync(join(repo, '.git', 'review-feedback', 'VERSION'), '4\n');
  reads.reset();
  assert.equal(readThread(repo, 'feat/x').length, 3);
  assert.equal(reads.git(), 1);
  assert.equal(threadSignature(repo, 'feat/x'), null);
});

test('within one pass a thread too fresh to keep is read once, and so is one read through the bridge\'s command', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'two');
  bridgeVersion(repo);
  const reads = countReads(t);
  assert.equal(threadSignature(repo, 'feat/x'), null, 'outside a pass a fresh thread is not kept');
  let first: string | null = null;
  threadPass(() => {
    first = threadSignature(repo, 'feat/x');
    assert.ok(first);
    assert.equal(readThread(repo, 'feat/x').length, 2);
    // A nested pass joins the one under way.
    threadPass(() => readThread(repo, 'feat/x'));
    readThread(repo, 'feat/x')[0]!.verdict = 'converged';
    assert.equal(readThread(repo, 'feat/x')[0]!.verdict, 'findings', 'each caller has its own copy');
    assert.equal(threadSignature(repo, 'feat/x'), first);
  });
  assert.equal(reads.roundFiles(), 2, 'the pass read each file once');
  threadPass(() => {
    assert.notEqual(threadSignature(repo, 'feat/x'), first, 'the next pass does not reuse it');
    readThread(repo, 'feat/x');
    readThread(repo, 'feat/x');
  });
  assert.equal(reads.roundFiles(), 4, 'the next pass reads it again, once');
  // A new round within the pass still shows: its file is new.
  threadPass(() => {
    readThread(repo, 'feat/x');
    note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--replies-to', '2', '-m', 'three');
    assert.equal(readThread(repo, 'feat/x').length, 3);
  });

  writeFileSync(join(repo, '.git', 'review-feedback', 'VERSION'), '4\n');
  reads.reset();
  threadPass(() => {
    assert.ok(threadSignature(repo, 'feat/x'));
    assert.equal(readThread(repo, 'feat/x').length, 3);
    readThread(repo, 'feat/x')[0]!.body = 'changed';
    assert.equal(readThread(repo, 'feat/x')[0]!.body, 'one');
  });
  assert.equal(reads.git(), 1, 'the command runs once in the pass');
  threadPass(() => readThread(repo, 'feat/x'));
  assert.equal(reads.git(), 2, 'and once in the next');
  assert.equal(threadSignature(repo, 'feat/x'), null);
});

test('a round the bridge is still writing is not read until it is complete', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  const dir = join(repo, '.git', 'review-feedback', 'threads', 'feat-x');
  const one = readdirSync(dir).find((f) => f.startsWith('001-'))!;
  const short = /-([0-9a-f]+)\.md$/.exec(one)![1]!;
  const full = readFileSync(join(dir, one), 'utf8').replace(/^round: +1$/m, 'round:       2').replace('agent:       codex-reviewer', 'agent:       claude-author')
    .replace('role:        reviewer', 'role:        author').replace(/^verdict:.*\n/m, '').replace(/\none\n$/, '\ntwo\n');
  const two = join(dir, `002-claude-author-${short}.md`);
  const claim = join(dir, '.claim-002');
  const rounds = () => readThread(repo, 'feat/x').map((r) => r.n);

  // The claim taken, the file opened: nothing in it, then the header's first lines.
  writeFileSync(claim, '');
  writeFileSync(two, '---\n');
  assert.deepEqual(rounds(), [1]);
  writeFileSync(two, full.slice(0, full.indexOf('base:')));
  assert.deepEqual(rounds(), [1]);
  // The header complete, the body still being written: the claim holds it back.
  writeFileSync(two, full.slice(0, full.indexOf('two')));
  assert.deepEqual(rounds(), [1]);
  threadPass(() => assert.deepEqual(rounds(), [1]));
  // The claim dropped: the round is read, and its whole body.
  writeFileSync(two, full);
  unlinkSync(claim);
  assert.deepEqual(rounds(), [1, 2]);
  assert.equal(readThread(repo, 'feat/x')[1]!.body, 'two');
  settle(repo);
  assert.deepEqual(rounds(), [1, 2]);

  // Without a claim, a header that does not match its file name is not a round.
  const three = join(dir, `003-codex-reviewer-${short}.md`);
  writeFileSync(three, full.replace('round:       2', 'round:       4'));
  assert.deepEqual(rounds(), [1, 2]);
  writeFileSync(three, '---\nround:       3\n');
  assert.deepEqual(rounds(), [1, 2], 'a header that does not close is not a round');
  rmSync(three);

  // A writer that died after the header, its claim left behind: the unfinished round, a converged verdict with no body, stays out however old the claim.
  const header = full.replace('round:       2', 'round:       3').replace('agent:       claude-author', 'agent:       codex-reviewer')
    .replace('role:        author', 'role:        reviewer').replace(/^(role:.*)$/m, '$1\nverdict:     converged');
  const abandoned = join(dir, `003-codex-reviewer-${short}.md`);
  writeFileSync(join(dir, '.claim-003'), '');
  writeFileSync(abandoned, header.slice(0, header.indexOf('two')));
  assert.deepEqual(rounds(), [1, 2]);
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(join(dir, '.claim-003'), old, old);
  utimesSync(abandoned, old, old);
  assert.deepEqual(rounds(), [1, 2], 'an old claim still keeps its round out');
  assert.deepEqual(threadPass(() => rounds()), [1, 2]);
  assert.ok(threadSignature(repo, 'feat/x'), 'settled, a thread with an abandoned claim is kept');

  // The reader's position counts the rounds given: with round 3 held back, a cursor at 2 is round 2, read.
  writeFileSync(join(repo, '.git', 'review-feedback', 'cursors', 'feat-x', 'codex-reviewer'), '2\n');
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', readThread(repo, 'feat/x')), 2);
  writeFileSync(join(repo, '.git', 'review-feedback', 'cursors', 'feat-x', 'codex-reviewer'), '1\n');
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', readThread(repo, 'feat/x')), 1);

  // Published: the claim dropped once the file is whole.
  writeFileSync(abandoned, header);
  unlinkSync(join(dir, '.claim-003'));
  assert.deepEqual(rounds(), [1, 2, 3]);
  assert.equal(readThread(repo, 'feat/x')[2]!.verdict, 'converged');
  assert.equal(readThread(repo, 'feat/x')[2]!.body, 'two');
});

test('a read position with the next round still being written is the last round read', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  // claude-author reads round 1: its cursor moves to 1.
  execFileSync('git', ['review-feedback', '--as', 'claude-author'], { cwd: repo, stdio: 'pipe' });
  const dir = join(repo, '.git', 'review-feedback', 'threads', 'feat-x');
  const one = readdirSync(dir).find((f) => f.startsWith('001-'))!;
  writeFileSync(join(dir, '.claim-002'), '');
  writeFileSync(join(dir, one.replace(/^001-codex-reviewer/, '002-codex-reviewer')), '---\nround:       2\n');
  const rounds = readThread(repo, 'feat/x');
  assert.deepEqual(rounds.map((r) => r.n), [1]);
  assert.equal(readPosition(repo, 'feat/x', 'claude-author', rounds), 1, 'round 1 is read');
  assert.equal(readPosition(repo, 'feat/x', 'codex-reviewer', rounds), 1);
  assert.equal(readPosition(repo, 'feat/x', 'nobody', rounds), 0);
});

test('a VERSION that is there but cannot be read fails the read instead of hiding the thread', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const repo = makeRepo(t);
  execFileSync('git', ['review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one'], { cwd: repo, stdio: 'pipe' });
  const version = join(repo, '.git', 'review-feedback', 'VERSION');
  assert.equal(bridgeVersion(repo), 4);
  chmodSync(version, 0o000);
  assert.throws(() => bridgeVersion(repo), /EACCES/);
  assert.throws(() => readThread(repo, 'feat/x'), /EACCES/);
  assert.throws(() => threadSignature(repo, 'feat/x'), /EACCES/);
  chmodSync(version, 0o644);
  assert.equal(readThread(repo, 'feat/x').length, 1);
  // No VERSION at all: no bridge.
  rmSync(version);
  assert.equal(bridgeVersion(repo), 0);
});

test('a bare repository\'s bridge is found, and a directory in no repository costs no git', (t) => {
  const top = tempDir(t);
  const bare = join(top, 'bare.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('bash', [INSTALL], { cwd: bare, stdio: 'pipe' });
  const reads = countReads(t);
  assert.equal(commonDir(bare), realpathSync(bare));
  assert.equal(bridgeVersion(bare), 4);
  assert.equal(reads.git(), 1);
  const plain = join(top, 'plain');
  execFileSync('mkdir', [plain]);
  assert.equal(commonDir(plain), null);
  assert.equal(bridgeVersion(plain), 0);
  // A stray .git above the temp directory (an empty /tmp/.git, say) makes the path look like a repository's, and git is asked.
  const above: string[] = [];
  for (let d = top; dirname(d) !== d; d = dirname(d)) above.push(dirname(d));
  const stray = above.find((d) => existsSync(join(d, '.git')));
  if (stray) t.diagnostic(`${stray}/.git exists: not checking that a directory in no repository costs no git`);
  else assert.equal(reads.git(), 1, 'no git for a directory in no repository');
});

test('a round file that cannot be read fails the read instead of being left out', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'two');
  settle(repo);
  assert.equal(readThread(repo, 'feat/x').length, 2);
  const dir = join(repo, '.git', 'review-feedback', 'threads', 'feat-x');
  const two = join(dir, readdirSync(dir).find((f) => f.startsWith('002-'))!);
  // Its owner can still remove it, so the test's directory goes either way.
  chmodSync(two, 0o000);
  assert.throws(() => readThread(repo, 'feat/x'), /cannot read round file .*002-/);
  assert.throws(() => threadPass(() => readThread(repo, 'feat/x')), /cannot read round file/);
  chmodSync(two, 0o644);
  assert.equal(readThread(repo, 'feat/x').length, 2);
});

test('the common git dir is asked again when the repository at a path changes', (t) => {
  const a = makeRepo(t);
  const b = makeRepo(t);
  const common = (repo: string) => realpathSync(join(repo, '.git'));
  const top = tempDir(t);
  const link = join(top, 'repo');
  symlinkSync(a, link);
  const reads = countReads(t);
  assert.equal(commonDir(link), common(a));
  assert.equal(commonDir(link), common(a));
  assert.equal(reads.git(), 1, 'asked once while the repository is the same');

  // The path now leads to another repository.
  unlinkSync(link);
  symlinkSync(b, link);
  assert.equal(commonDir(link), common(b));

  // A linked worktree's gitfile rewritten in place to name another repository's worktree.
  const wa = join(top, 'wa');
  const wb = join(top, 'wb');
  execFileSync('git', ['worktree', 'add', '-q', '--detach', wa], { cwd: a, stdio: 'pipe' });
  execFileSync('git', ['worktree', 'add', '-q', '--detach', wb], { cwd: b, stdio: 'pipe' });
  assert.equal(commonDir(wa), common(a));
  writeFileSync(join(wa, '.git'), readFileSync(join(wb, '.git'), 'utf8'));
  assert.equal(commonDir(wa), common(b));

  // A repository replaced in place.
  rmSync(join(a, '.git'), { recursive: true });
  assert.equal(commonDir(a), null);
  execFileSync('git', ['init', '-q'], { cwd: a });
  assert.equal(commonDir(a), common(a));
});

test('a thread with a round abandoned under its claim is kept, read once, and read again when the round is published', (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  const dir = join(repo, '.git', 'review-feedback', 'threads', 'feat-x');
  const one = readdirSync(dir).find((f) => f.startsWith('001-'))!;
  const two = join(dir, one.replace(/^001-codex-reviewer/, '002-claude-author'));
  const whole = readFileSync(join(dir, one), 'utf8').replace(/^round: +1$/m, 'round:       2').replace('agent:       codex-reviewer', 'agent:       claude-author')
    .replace('role:        reviewer', 'role:        author').replace(/^verdict:.*\n/m, '').replace(/\none\n$/, '\ntwo\n');
  writeFileSync(join(dir, '.claim-002'), '');
  writeFileSync(two, whole.slice(0, whole.indexOf('two')));
  settle(repo);
  const reads = countReads(t);
  const ns = () => readThread(repo, 'feat/x').map((r) => r.n);

  threadPass(() => {
    assert.deepEqual(ns(), [1]);
    assert.deepEqual(ns(), [1]);
  });
  assert.deepEqual(reads.roundFileReads().map((p) => p.slice(dir.length + 1)), [one], 'the published round is read once; the claimed one not at all');
  threadPass(() => ns());
  assert.deepEqual(ns(), [1]);
  assert.equal(reads.roundFiles(), 1, 'the next pass, and a read outside one, read nothing');
  assert.deepEqual({ ...readThreadCounts(repo) }, { 'feat-x': 1 }, 'the count is of published rounds, as readThread gives them');

  // Published: the file written whole, the claim dropped. Both files are read, once.
  writeFileSync(two, whole);
  unlinkSync(join(dir, '.claim-002'));
  settle(repo);
  reads.reset();
  threadPass(() => {
    assert.deepEqual(ns(), [1, 2]);
    assert.deepEqual(ns(), [1, 2]);
  });
  assert.equal(reads.roundFiles(), 2);
  reads.reset();
  threadPass(() => ns());
  assert.equal(reads.roundFiles(), 0);
  assert.deepEqual({ ...readThreadCounts(repo) }, { 'feat-x': 2 });
});

test('a thread that cannot be read counts as unknown, and every other thread keeps its count', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const repo = makeRepo(t);
  const note = (...a: string[]) => execFileSync('git', ['review-note', ...a], { cwd: repo, stdio: 'pipe' });
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'one');
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'two');
  note('--branch', 'main', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'elsewhere');
  const other = join(repo, '.git', 'review-feedback', 'threads', 'main');
  const file = join(other, readdirSync(other)[0]!);
  chmodSync(file, 0o000);
  assert.deepEqual({ ...readThreadCounts(repo) }, { 'feat-x': 2, main: null });
  assert.equal(readThread(repo, 'feat/x').length, 2);
  chmodSync(file, 0o644);
  assert.deepEqual({ ...readThreadCounts(repo) }, { 'feat-x': 2, main: 1 });

  // The store's threads directory searchable but not listable: no count is known, and the failure is thrown, not taken for none.
  const threads = join(repo, '.git', 'review-feedback', 'threads');
  chmodSync(threads, 0o111);
  try {
    assert.throws(() => readThreadCounts(repo), /EACCES/);
  } finally {
    // Listable again, so the test's directory can be removed.
    chmodSync(threads, 0o755);
  }
  assert.deepEqual({ ...readThreadCounts(repo) }, { 'feat-x': 2, main: 1 });
});

test('a reviewer round names the commit it reviewed: stamped with it, the branch tip beside it, and a notice when the branch moved', (t) => {
  const repo = makeRepo(t);
  assert.equal(bridgeVersion(repo), 4);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  g('commit', '-q', '--allow-empty', '-m', 'reviewed');
  const reviewed = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'pushed during the review');
  const tip = g('rev-parse', 'HEAD');
  const note = (...a: string[]) => spawnSync('git', ['review-note', ...a], { cwd: repo, encoding: 'utf8' });

  const moved = note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--commit', reviewed.slice(0, 7), '-m', 'ok');
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stderr, new RegExp(`feat/x is at ${tip.slice(0, 7)}, past ${reviewed.slice(0, 7)}, the commit this round reviewed: the round is stamped with ${reviewed.slice(0, 7)}, and the commits after it still need review`));
  assert.match(moved.stdout.trim(), new RegExp(`/001-codex-reviewer-${reviewed.slice(0, 7)}\\.md$`));
  const [r1] = readThread(repo, 'feat/x');
  assert.equal(r1!.commit, reviewed);
  assert.equal(r1!.tip, tip);

  // Named at the tip: stamped the same, and nothing to say.
  const atTip = note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--commit', 'HEAD', '-m', 'ok');
  assert.equal(atTip.stderr, '');
  const r2 = readThread(repo, 'feat/x')[1]!;
  assert.deepEqual([r2.commit, r2.tip], [tip, tip]);

  // Not named: the tip, as in format 3, with no tip line.
  assert.equal(note('--as', 'claude-author', '--role', 'author', '-m', 'reply').status, 0);
  const r3 = readThread(repo, 'feat/x')[2]!;
  assert.deepEqual([r3.commit, r3.tip], [tip, undefined]);

  // Only a reviewer names a commit, and only one that resolves.
  assert.match(note('--as', 'claude-author', '--role', 'author', '--commit', 'HEAD', '-m', 'x').stderr, /--commit is only valid with --role reviewer/);
  assert.match(note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '--commit', 'nope', '-m', 'x').stderr, /cannot resolve commit: nope/);
  assert.equal(readThread(repo, 'feat/x').length, 3);
});
