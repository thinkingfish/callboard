// A launch tmux refuses partway, with no tmux server: a stand-in tmux on
// PATH takes new-session and fails the respawn that would start the harness.
// The live launches, and the long briefings that go in a file, are in
// e2e-launch.test.ts and e2e-long-briefs.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup } from './helpers.ts';

test('a launch tmux fails partway is recorded failed with its cause, its half-made session is killed, and its briefing file goes', (t) => {
  const e = setup(t);
  const bin = join(e.dir, 'tmux-bin');
  const log = join(e.dir, 'tmux.log');
  mkdirSync(bin);
  // new-session succeeds; the respawn that starts the harness fails; anything else finds no session.
  writeFileSync(join(bin, 'tmux'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    'case "$*" in',
    '  *new-session*) exit 0 ;;',
    '  *respawn-pane*) echo "create window failed: fork failed: Resource temporarily unavailable" >&2; exit 1 ;;',
    '  *) echo "no server running" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  // Long enough to go in a file, as e2e-long-briefs.test.ts's.
  const brief = Array.from({ length: 400 }, (_, i) => `Requirement ${i + 1}: keep every line of this brief in the briefing.`).join('\n');
  const task = basicInitiative(e, { profileDir: e.profile('acme'), brief });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');

  const out = e.cbRaw({}, 'start', task, '--force').out;
  assert.match(out, /demo\.1\.author: failed: .*create window failed: fork failed: Resource temporarily unavailable/);
  const [l] = rows<{ id: number; status: string; cause: string; adapter_ref: string }>(e, 'SELECT id, status, cause, adapter_ref FROM launches');
  assert.equal(l!.status, 'failed');
  assert.match(l!.cause, /create window failed/);
  assert.equal(rows<{ status: string }>(e, "SELECT status FROM participants WHERE id = 'demo.1.author'")[0]!.status, 'failed');
  // The session tmux made before the failure is killed by its exact name.
  assert.match(readFileSync(log, 'utf8'), new RegExp(`kill-session -t =${l!.adapter_ref}\\n`));
  // Nothing will read the briefing file it wrote, so it is removed.
  const file = join(e.home, 'briefings', `L${l!.id}.md`);
  assert.match(e.cb('log', task), new RegExp(`briefing \\(\\d+ bytes\\) in ${file.replaceAll('.', '\\.')}`));
  assert.ok(!existsSync(file));
  assert.match(e.cb('log', task), new RegExp(`L${l!.id} author: .*create window failed`));
});
