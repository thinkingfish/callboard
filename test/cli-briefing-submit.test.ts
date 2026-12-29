// briefing submit checks a briefing's ## headings before it spools, with no
// database to read, as in a lane, so the advisor hears what is missing, not
// the developer. Only the new structure passes: for a code change TL;DR, why,
// insight, "If you …" per audience, Action Items, and the validation
// addendum; for a docs task Summary and Action Items. A TL;DR or Summary over
// its limit is refused, saying what to cut. No session: the command runs
// against a home with no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';
import { OLD_CODE, OLD_DOCS, REFERENCE, briefing, docsBriefing } from './briefing-fixtures.ts';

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

test('briefing submit takes a briefing in the new structure, for a code change and a docs task', (t) => {
  const submit = submitter(t);
  for (const [body, more] of [[briefing(), []], [briefing(), ['--kind', 'code']], [docsBriefing(), ['--kind', 'docs']], [briefing({ audiences: ['If you a', 'If you are b'] }), []]] as const) {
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

test('briefing submit refuses a TL;DR over two sentences or 50 words, saying how far over it is and what to cut', (t) => {
  const submit = submitter(t);
  const three = submit(briefing({ tldr: 'One thing changed. Another did. So did a third.' }));
  assert.notEqual(three.status, 0, 'three sentences');
  assert.match(three.stderr, /the TL;DR has 3 sentences; the limit is 2 \(a sentence ends at .*code spans end none\)\. Cut /);
  assert.match(submit(briefing({ tldr: 'Short.\n\n## TL;DR\nOne. Two. Three.' })).stderr, /more than one ## heading for: TL;DR/);
  const long = submit(briefing({ tldr: `${Array.from({ length: 51 }, (_, i) => `word${i}`).join(' ')}.` }));
  assert.notEqual(long.status, 0, 'one very long sentence');
  assert.match(long.stderr, /the TL;DR has 51 words; the limit is 50\. .*Cut /);
});

test("briefing submit takes only Summary and Action Items for a docs task, and refuses a Summary over 150 words", (t) => {
  const submit = submitter(t);
  const old = submit(REFERENCE, '--kind', 'docs');
  assert.notEqual(old.status, 0, "a code change's sections, for a docs task");
  assert.match(old.stderr, /no ## heading for: Summary\. Its sections, as ## headings in this order: Summary; Action Items/);
  const extra = submit(`${docsBriefing()}\n\n## The key insight\nOne idea.`, '--kind', 'docs');
  assert.notEqual(extra.status, 0, 'a third section');
  assert.match(extra.stderr, /only Summary and Action Items; leave out: The key insight/);
  const long = submit(docsBriefing({ summary: 'word '.repeat(151) }), '--kind', 'docs');
  assert.notEqual(long.status, 0);
  assert.match(long.stderr, /the Summary has 151 words; the limit is 150\. /);
  // In a lane the task's kind cannot be read: without --kind, the refusal says how to give it.
  assert.match(submit(docsBriefing()).stderr, /for a docs task, pass --kind docs/);
});
