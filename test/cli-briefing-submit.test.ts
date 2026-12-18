// briefing submit checks a briefing's ## headings before it spools, with no
// database to read, as in a lane, so the advisor hears what is missing, not
// the developer. Only the new structure passes (TL;DR, why, insight, "If
// you …" per audience, Action Items, the validation addendum), for a code
// change and a docs task alike; one in the old structure is refused. No
// session: the command runs against a home with no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';
import { OLD_CODE, OLD_DOCS, REFERENCE, briefing } from './briefing-fixtures.ts';

function submitter(t: { after: (fn: () => void) => void }): (body: string, ...more: string[]) => { status: number | null; stderr: string } {
  const home = tempDir(t);
  const draft = join(home, 'briefing.md');
  return (body, ...more) => {
    writeFileSync(draft, body);
    return spawnSync(join(ROOT, 'bin', 'callboard'), ['briefing', 'submit', '--task', 'demo.4', '--file', draft, '--depth', 'normal', '--no-docs', 'nothing new', ...more], {
      encoding: 'utf8', env: { ...process.env, CALLBOARD_HOME: join(home, 'cb'), CALLBOARD_PARTICIPANT: 'advisor-acme.advisor', CALLBOARD_LANE: 'acme' },
    });
  };
}

test('briefing submit refuses a briefing in the old structure, of either kind, with or without --kind, naming the sections it lacks and the order', (t) => {
  const submit = submitter(t);
  const none = submit(OLD_CODE);
  assert.notEqual(none.status, 0, 'an old code briefing, without --kind');
  assert.match(none.stderr, /the briefing has no ## heading for: TL;DR; If you …; Action Items; Addendum: validation \(optional\)\. Its sections, as ## headings in this order: TL;DR; Why it exists; The key insight; If you …/);
  assert.notEqual(submit(OLD_CODE, '--kind', 'code').status, 0, 'an old code briefing, --kind code');
  assert.notEqual(submit(OLD_DOCS, '--kind', 'docs').status, 0, 'an old docs briefing, --kind docs');
  assert.notEqual(submit(OLD_DOCS).status, 0, 'an old docs briefing, without --kind');
});

test('briefing submit takes a briefing in the new structure, for a code change and a docs task, with or without --kind', (t) => {
  const submit = submitter(t);
  for (const [body, more] of [[briefing(), []], [REFERENCE, ['--kind', 'code']], [REFERENCE, ['--kind', 'docs']], [briefing({ audiences: ['If you a', 'If you are b'] }), []]] as const) {
    const r = submit(body, ...more);
    assert.equal(r.status, 0, `${more.join(' ') || 'no --kind'}: ${r.stderr}`);
  }
  // A fence opened on a list bullet, closed by its indented fence, hides no heading after it.
  const listFence = briefing({ actions: '**Read for yourself**\n- ```sh\n  npm test\n  ```\n- Then read it.' });
  assert.equal(submit(listFence).status, 0, submit(listFence).stderr);
  // With CRLF line ends, a fence still closes.
  const crlf = briefing({ actions: '**Read for yourself**\n```sh\nnpm test\n```\n- Then read it.' }).replace(/\n/g, '\r\n');
  assert.equal(submit(crlf).status, 0, submit(crlf).stderr);
  assert.match(submit(briefing(), '--kind', 'other').stderr, /--kind is code or docs/);
});
