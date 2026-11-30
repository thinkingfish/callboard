import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bridgeVersion, parseThreadList, readPosition, readThread, readThreadCounts } from '../src/core/thread.ts';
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
