import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bridgeVersion, parseThreadList, readPosition, readThread, readThreadCommand, readThreadCounts, threadSignature } from '../src/core/thread.ts';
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
  assert.equal(bridgeVersion(repo), 3);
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
  const entries = (r: Record<string, number> | null) => (r ? Object.entries(r) : null);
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
