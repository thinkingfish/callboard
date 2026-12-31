// briefing submit checks a briefing before it spools, with no database to
// read, as in a lane, so the advisor hears what is wrong, not the developer.
// A briefing says only where the advisor disagrees and the bigger picture,
// each when there is something, in 250 words at most; with neither, --nothing,
// for which Callboard writes the one line. The form before it is refused with
// the new one named. No session: the command runs against a home with no
// database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';
import { OLD_CODE, briefing, docsBriefing, shortBriefing } from './briefing-fixtures.ts';

type T = { after: (fn: () => void) => void };

function advisor(t: T): { run: (...args: string[]) => { status: number | null; stdout: string; stderr: string }; file: (text: string, name?: string) => string; spooled: () => Record<string, unknown>[] } {
  const home = tempDir(t);
  const cb = join(home, 'cb');
  return {
    run: (...args) => spawnSync(join(ROOT, 'bin', 'callboard'), args, {
      encoding: 'utf8', env: { ...process.env, CALLBOARD_HOME: cb, CALLBOARD_PARTICIPANT: 'advisor-acme.advisor', CALLBOARD_LANE: 'acme' },
    }),
    file: (text, name = 'briefing.md') => {
      writeFileSync(join(home, name), text);
      return join(home, name);
    },
    spooled: () => readdirSync(join(cb, 'spool')).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(cb, 'spool', f), 'utf8')) as Record<string, unknown>),
  };
}
const submitter = (t: T) => {
  const a = advisor(t);
  return (text: string, ...more: string[]) => a.run('briefing', 'submit', '--task', 'demo.4', '--file', a.file(text), ...more);
};

test('briefing submit takes a disagreement, a bigger picture, or both, with no depth, kind, or note for the docs', (t) => {
  const submit = submitter(t);
  for (const text of [shortBriefing({ disagree: '- Three tries is too few: `src/retry.ts:40`.' }), shortBriefing({ bigger: 'Two open tasks need this.' }), shortBriefing({ disagree: '- A.', bigger: 'B.' })]) {
    const r = submit(text);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /briefing on demo\.4 queued/);
  }
});

test('briefing submit --nothing takes no file: the advisor has nothing to add', (t) => {
  const a = advisor(t);
  const r = a.run('briefing', 'submit', '--task', 'demo.4', '--nothing');
  assert.equal(r.status, 0, r.stderr);
  const [x] = a.spooled();
  assert.match(JSON.stringify(x), /"nothing":true/);
  assert.notEqual(a.run('briefing', 'submit', '--task', 'demo.4', '--nothing', '--file', a.file(shortBriefing({ bigger: 'B.' }))).status, 0, '--nothing with a file');
  assert.match(a.run('briefing', 'submit', '--task', 'demo.4').stderr, /usage: briefing submit --task T \(--file F \| --nothing\)/);
});

test('briefing submit refuses more than 250 words in all, and says to keep the longer case for when the developer asks', (t) => {
  const submit = submitter(t);
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  assert.equal(submit(shortBriefing({ bigger: words(247) })).status, 0, 'its heading counts: 3 words and 247');
  const long = submit(shortBriefing({ bigger: words(248) }));
  assert.notEqual(long.status, 0);
  assert.match(long.stderr, /the briefing has 251 words; the limit is 250\. .*when the developer asks/);
});

test('briefing submit refuses any other section, text before the first, a section twice, and one that says nothing', (t) => {
  const submit = submitter(t);
  for (const [text, why] of [
    [`${shortBriefing({ disagree: '- A.' })}\n\n## Action Items\n- Wait for CI.`, /only "## Where I disagree" and "## The bigger picture"; leave out: Action Items/],
    [`The change adds retries.\n\n${shortBriefing({ disagree: '- A.' })}`, /text before its first section/],
    [`${shortBriefing({ disagree: '- A.' })}\n\n## Where I disagree\n- B.`, /more than one ## heading for: Where I disagree/],
    [shortBriefing({ disagree: '', bigger: 'B.' }), /"Where I disagree" says nothing: leave the section out/],
    [shortBriefing({ disagree: 'Three tries is too few.' }), /"Where I disagree" is a list, one point an item/],
    [shortBriefing({ disagree: 'None.' }), /"Where I disagree" says nothing: .*--nothing/],
    [shortBriefing({ disagree: '- A.', bigger: 'Nothing to add.' }), /"The bigger picture" says nothing/],
    ['It looks good.', /no ## heading/],
  ] as const) {
    const r = submit(text);
    assert.notEqual(r.status, 0, text);
    assert.match(r.stderr, why, text);
  }
  // A heading inside a fence is code.
  const fenced = submit(shortBriefing({ disagree: '- This prints a heading:\n  ```sh\n  # not one\n  ## nor this\n  ```\n  It should not.' }));
  assert.equal(fenced.status, 0, fenced.stderr);
});

test('a session with the prompt from before is refused, and told the form now', (t) => {
  const submit = submitter(t);
  for (const [text, ...more] of [[briefing(), '--depth', 'normal', '--no-docs', 'n'], [docsBriefing(), '--depth', 'short', '--no-docs', 'n', '--kind', 'docs'], [OLD_CODE]] as const) {
    const r = submit(text, ...more);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /## Where I disagree.*## The bigger picture.*--nothing/s);
    assert.doesNotMatch(r.stderr, /Unknown option/);
  }
});

test('briefing docs hands over a note for the docs after the briefing, read as the brief of a docs task', (t) => {
  const a = advisor(t);
  const note = ['# Explain retry budgets', '## The key insight', 'A.', '## The behavior, as users and agents see it', 'B.', '## Concepts the docs do not explain', 'C.', '## Readers', 'D.'].join('\n');
  const r = a.run('briefing', 'docs', '--task', 'demo.4', '--file', a.file(note, 'docs.md'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(a.run('briefing', 'docs', '--task', 'demo.4', '--file', a.file('No title.', 'docs.md')).stderr, /its first line is "# <title>"/);
});
