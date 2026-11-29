import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bridgeVersion, readPosition, readThread } from '../src/core/thread.ts';

const INSTALL = resolve(import.meta.dirname, '../bridge/install.sh');

export function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cb-thread-'));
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

test('reads rounds with verdicts and keeps read positions', () => {
  const repo = makeRepo();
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
