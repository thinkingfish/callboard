// callboard ask --kind pr-body checks that the PR's text opens with a TL;DR
// the developer can read in one look: at most three sentences and 75 words.
// What they must decide or check is the author's to say; it is not checked.
// No session: the command runs against a home with no database, as in a lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';

function asker(t: { after: (fn: () => void) => void }): (text: string) => { status: number | null; stderr: string } {
  const home = tempDir(t);
  return (text) => {
    writeFileSync(join(home, 'body.md'), text);
    return spawnSync(join(ROOT, 'bin', 'callboard'), ['ask', '--task', 'demo.4', '--kind', 'pr-body', '--title', 'Add retries', '--file', join(home, 'body.md'), 'Approve?'], {
      encoding: 'utf8', env: { ...process.env, CALLBOARD_HOME: join(home, 'cb'), CALLBOARD_PARTICIPANT: 'demo.4.author', CALLBOARD_LANE: 'acme' },
    });
  };
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

test("ask takes a PR text that opens with a short TL;DR, with or without what the developer must decide", (t) => {
  const ask = asker(t);
  for (const ok of [
    '## TL;DR\nRetries stop after three tries. The status line says why. Nothing else changes.\n\n## Changes\n- One.\n',
    '\n## TL;DR\n\nRetries stop.\n\n## To decide or check\n- Three tries, not five.\n',
    `## tl;dr\r\n${words(75)}\r\n`,
  ]) assert.equal(ask(ok).status, 0, ok);
});

test('ask refuses a PR text with no TL;DR at its start, two of them, an empty one, or one over three sentences or 75 words', (t) => {
  const ask = asker(t);
  for (const [text, why] of [
    ['## Summary\nIt retries.\n', /must open with "## TL;DR"/],
    ['It retries.\n\n## TL;DR\nIt retries.\n', /must open with "## TL;DR"/],
    ['# Retries\n\n## TL;DR\nIt retries.\n', /must open with "## TL;DR"/],
    ['## TL;DR\n\n## Changes\nOne.\n', /the TL;DR is empty/],
    ['## TL;DR\nOne. Two. Three. Four.\n', /the TL;DR has 4 sentences; the limit is 3/],
    [`## TL;DR\n${words(76)}\n`, /the TL;DR has 76 words; the limit is 75/],
    ['## TL;DR\nOne.\n\n## TL;DR\nTwo.\n', /more than one "## TL;DR"/],
  ] as const) {
    const r = ask(text);
    assert.notEqual(r.status, 0, text);
    assert.match(r.stderr, why, text);
  }
});
