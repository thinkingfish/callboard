// The digest's windows, against a temp database with a frozen clock: each
// day's cut is settled once, in order, whether or not it writes a digest; the
// writer's open inputs hold a cut for at most six hours; a drift input is
// reported when it is new by the cut, and again when it grows or is decided;
// drift from before the upgrade is never reported. And the pure rules: the
// briefing in brief, what it left for the developer, and digest.at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type DB, openDb } from '../src/db.ts';
import { nowMs } from '../src/clock.ts';
import { run, all } from '../src/store.ts';
import { setPref } from '../src/prefs.ts';
import { bodyOf, settleDigests } from '../src/digest.ts';
import { briefOf, digestMarkdown, flagOf, parseDigestAt, renderDigest, type DigestBody } from '../src/core/digest.ts';
import { parseMarkdown, type MdBlock, type MdInline } from '../src/core/markdown.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { frozenClock, tempDir, type Cleanup } from './helpers.ts';
import { OLD_CODE, OLD_DOCS, REFERENCE, REFERENCE_TLDR, briefing, docsBriefing, shortBriefing } from './briefing-fixtures.ts';

const HOUR = 60 * 60_000;

interface World { c: Ctx; db: DB; path: string; to: (day: number, hhmm: string) => void; iso: () => string }

/** A home with workspace acme, its digest at 18:00 UTC, and the clock at day 0, 12:00 UTC (day 0 is the day after the clock's start). */
function world(t: Cleanup, before?: (db: DB) => void): World {
  const home = tempDir(t);
  const prev = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = home;
  t.after(() => {
    if (prev === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = prev;
  });
  const clock = frozenClock(t, home);
  const start = new Date(nowMs());
  const day0 = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1);
  const to = (day: number, hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    const target = day0 + day * 24 * HOUR + h! * HOUR + m! * 60_000;
    assert.ok(target >= nowMs(), `the clock only moves forward (to day ${day} ${hhmm})`);
    clock.advance(target - nowMs());
  };
  to(0, '12:00');
  const path = join(home, 'callboard.db');
  let db = openDb(path);
  run(db, "INSERT INTO clients (name, claude_profile) VALUES ('acme', '/p')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", new Date(nowMs()).toISOString());
  setPref(db, { layer: 'client', scope: 'acme' }, 'digest.at', '18:00 UTC');
  if (before) {
    before(db);
    // Drift recorded before the digest existed: the migration takes it as already reported.
    db.exec('DROP TABLE digest_inputs');
    db.close();
    db = openDb(path);
  }
  t.after(() => db.close());
  return { c: { db, adapter: {} as TmuxAdapter, out: () => {} }, db, path, to, iso: () => new Date(nowMs()).toISOString() };
}

function closeTask(w: World, id: string): void {
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at, outcome) VALUES (?, 'demo', '/r', ?, ?, ?, ?, 'converged')",
    id, `feat/${id}`, `Task ${id}`, w.iso(), w.iso());
}

function drift(w: World, to: string): number {
  return Number(run(w.db, "INSERT INTO writer_inputs (client, kind, repo, from_rev, to_rev, text, status, created_at) VALUES ('acme', 'drift', '/r', 'aaa', ?, 'drift', 'waiting', ?)", to, w.iso()).lastId);
}

const digests = (db: DB) => all<{ id: number; day: string; until: string }>(db, 'SELECT id, day, until FROM digests ORDER BY id');
const cuts = (db: DB) => all<{ day: string; digest_id: number | null }>(db, 'SELECT day, digest_id FROM digest_cuts ORDER BY cut_at');

test("a quiet first day records its cut, and a task that closes after it is in the next day's digest", (t) => {
  const w = world(t);
  w.to(0, '18:30');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 0, 'nothing to say: no digest');
  assert.deepEqual(cuts(w.db).map((x) => x.digest_id), [null], 'but the cut is settled');
  w.to(0, '19:00');
  closeTask(w, 'demo.1');
  w.to(1, '18:30');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 1);
  assert.deepEqual(bodyOf(w.db, digests(w.db)[0]!.id).tasks.map((x) => x.id), ['demo.1']);
});

test("a cut the writer holds past midnight settles first, up to its cut, and the next day's after it", (t) => {
  const w = world(t);
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  w.to(0, '17:00');
  const input = drift(w, 'bbb');
  w.to(0, '18:30');
  settleDigests(w.c);
  assert.equal(cuts(w.db).length, 0, 'the writer has an input from before the cut');
  w.to(0, '20:00');
  closeTask(w, 'demo.1');
  w.to(1, '01:00');
  run(w.db, "UPDATE writer_inputs SET status = 'closed', reason = 'nothing to change', decided_at = ? WHERE id = ?", w.iso(), input);
  settleDigests(w.c);
  const [d0] = digests(w.db);
  assert.ok(d0, "day 0's digest, written once the writer finished");
  const b0 = bodyOf(w.db, d0.id);
  assert.deepEqual(b0.drift.map((x) => [x.input, x.status]), [[input, 'closed']]);
  assert.deepEqual(b0.tasks, [], 'the 20:00 close is after its cut');
  w.to(1, '18:30');
  settleDigests(w.c);
  const all = digests(w.db);
  assert.equal(all.length, 2);
  assert.notEqual(all[0]!.day, all[1]!.day);
  assert.deepEqual(bodyOf(w.db, all[1]!.id).tasks.map((x) => x.id), ['demo.1']);
});

test("a task whose later round's briefing stayed off its PR still links the briefing the PR carries", (t) => {
  const w = world(t);
  w.to(0, '13:00');
  closeTask(w, 'demo.1');
  const comment = 'https://github.com/acme/demo/pull/7#issuecomment-1';
  const add = (round: number, what: string, url: string | null) => run(w.db,
    "INSERT INTO briefings (task_id, round, commit_sha, client, status, text, created_at, written_at, audience, posted_url) VALUES ('demo.1', ?, 'abc', 'acme', 'written', ?, ?, ?, 'pr', ?)",
    round, `## What changed, as behavior\n${what}\n`, w.iso(), w.iso(), url);
  add(1, 'Retries stop after three tries.', comment);
  add(2, 'The journal entry is closed.', null);
  w.to(0, '18:30');
  settleDigests(w.c);
  assert.equal(bodyOf(w.db, digests(w.db)[0]!.id).tasks[0]!.briefing!.url, comment);
});

test('the writer holds a cut for at most six hours, and the digest says what it still had', (t) => {
  const w = world(t);
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  w.to(0, '17:00');
  const input = drift(w, 'bbb');
  w.to(0, '23:59');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 0);
  w.to(1, '00:01');
  settleDigests(w.c);
  const [d] = digests(w.db);
  assert.ok(d);
  const b = bodyOf(w.db, d.id);
  assert.deepEqual(b.drift.map((x) => [x.input, x.status]), [[input, 'waiting']]);
  assert.match(b.writerWait.join('\n'), new RegExp(`W${input}`));
});

test('a drift input reported as waiting is reported again with its grown range and its outcome, and once more never', (t) => {
  const w = world(t);
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  w.to(0, '17:00');
  const input = drift(w, 'bbb');
  w.to(1, '00:01');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 1, 'written at the six-hour limit');
  w.to(1, '09:00');
  run(w.db, "UPDATE writer_inputs SET to_rev = 'ccc' WHERE id = ?", input);
  w.to(1, '12:00');
  run(w.db, "UPDATE writer_inputs SET status = 'tasked', task_id = 'demo.7', decided_at = ? WHERE id = ?", w.iso(), input);
  w.to(1, '18:30');
  settleDigests(w.c);
  const [, d1] = digests(w.db);
  assert.ok(d1);
  assert.deepEqual(bodyOf(w.db, d1.id).drift.map((x) => ({ input: x.input, from: x.from, to: x.to, status: x.status, task: x.task })),
    [{ input, from: 'aaa', to: 'ccc', status: 'tasked', task: 'demo.7' }]);
  w.to(2, '18:30');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 2, 'unchanged since: nothing new');
});

test('a drift input the developer dismissed is not reported to them', (t) => {
  const w = world(t);
  w.to(0, '17:00');
  const input = drift(w, 'bbb');
  run(w.db, "UPDATE writer_inputs SET status = 'dismissed', reason = 'no session started', decided_at = ? WHERE id = ?", w.iso(), input);
  w.to(1, '18:30');
  settleDigests(w.c);
  assert.deepEqual(digests(w.db), [], 'nothing else happened, so no digest is written for it');
});

test('drift from before the upgrade is never reported, and a quiet first day writes no digest', (t) => {
  const w = world(t, (db) => {
    const at = new Date(nowMs()).toISOString();
    run(db, "INSERT INTO writer_inputs (client, kind, repo, from_rev, to_rev, text, status, reason, created_at) VALUES ('acme', 'drift', '/r', 'a', 'b', 'old', 'closed', 'nothing to change', ?)", at);
    run(db, "INSERT INTO writer_inputs (client, kind, repo, from_rev, to_rev, text, status, task_id, created_at) VALUES ('acme', 'drift', '/r', 'b', 'c', 'old', 'tasked', 'demo.3', ?)", at);
  });
  for (const day of [0, 1, 2]) {
    w.to(day, '18:30');
    settleDigests(w.c);
  }
  assert.equal(digests(w.db).length, 0);
  assert.equal(cuts(w.db).length, 3);
});

test("an input created after a delayed cut waits for the next day's digest", (t) => {
  const w = world(t);
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  w.to(0, '17:00');
  const first = drift(w, 'bbb');
  w.to(0, '19:00');
  const later = drift(w, 'ccc');
  w.to(0, '20:00');
  run(w.db, "UPDATE writer_inputs SET status = 'closed', reason = 'nothing', decided_at = ? WHERE id = ?", w.iso(), first);
  settleDigests(w.c);
  const [d0] = digests(w.db);
  assert.ok(d0, 'settled at 20:00, once the input from before the cut was decided');
  assert.deepEqual(bodyOf(w.db, d0.id).drift.map((x) => x.input), [first]);
  w.to(1, '12:00');
  run(w.db, "UPDATE writer_inputs SET status = 'closed', reason = 'nothing', decided_at = ? WHERE id = ?", w.iso(), later);
  w.to(1, '18:30');
  settleDigests(w.c);
  const [, d1] = digests(w.db);
  assert.ok(d1);
  assert.deepEqual(bodyOf(w.db, d1.id).drift.map((x) => x.input), [later]);
});

test("the briefing in brief is its TL;DR, cut on a word at 800 characters; an old briefing's, the first paragraph of what changed, at 400", () => {
  assert.equal(briefOf(REFERENCE, 'docs'), REFERENCE_TLDR, 'the whole of the reference TL;DR, its pointer at Action Items included');
  assert.match(briefOf(REFERENCE, 'docs')!, /see Action Items\.$/);
  assert.equal(briefOf(briefing({ tldr: 'One.\n\nTwo.' }), 'code'), 'One. Two.');
  assert.equal(briefOf(docsBriefing({ summary: 'One.\n\nTwo.' }), 'docs'), 'One. Two.', "a docs task's, its Summary");
  const longest = Array.from({ length: 150 }, () => 'readers').join(' ');
  assert.equal(briefOf(docsBriefing({ summary: longest }), 'docs'), longest, 'whole, at the longest Summary taken');
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const cut = briefOf(briefing({ tldr: words(200) }), 'code')!;
  assert.ok(cut.length <= 801 && cut.length > 700, `${cut.length} characters`);
  assert.match(cut, /^word0 word1 .* word\d+…$/);
  // Old briefings, as stored.
  const code = `## Why it exists\nWhy.\n\n## What changed, as behavior\n${words(120)}\n\nSecond paragraph.\n\n## Judgment calls\nNone.`;
  const brief = briefOf(code, 'code')!;
  assert.ok(brief.length <= 401, `${brief.length} characters`);
  assert.match(brief, /^word0 word1 .* word\d+…$/);
  assert.equal(briefOf(OLD_CODE, 'code'), 'BEHAVIOR-OLD, the first paragraph.');
  assert.equal(briefOf(OLD_DOCS, 'docs'), 'SAYS-OLD');
  assert.equal(briefOf('## Why it exists\nWhy.', 'code'), null);
});

test("what a briefing left for the developer is its Action Items, unless it says there are none; an old briefing's, its unsettled questions", () => {
  assert.match(flagOf(REFERENCE)!, /^\*\*Review a mistake in the walkthrough\*\*\n- `delegate-handoff\.md:67`[\s\S]*\*\*Read for yourself\*\*/);
  assert.doesNotMatch(flagOf(REFERENCE)!, /Addendum|Checked against/);
  for (const none of ['None.', 'none', 'Nothing.', 'None: nothing needs you.']) assert.equal(flagOf(briefing({ actions: none })), null, none);
  assert.equal(flagOf(OLD_CODE), 'OPEN-OLD: is three enough?');
  const at = (body: string) => `## Risks and what to watch\nLittle.\n\n## Questions the advisor couldn't settle\n${body}\n\n## What collaborators need to know\nX.`;
  for (const none of ['None.', 'none', 'Nothing.', 'None: everything was settled.', 'No open questions.']) assert.equal(flagOf(at(none)), null, none);
  assert.equal(flagOf('## Why it exists\nWhy.'), null);
});

test('what a short briefing says is each of its sections under a label of its own, so one line still says whose it is; nothing to add leaves nothing', () => {
  assert.equal(flagOf(shortBriefing({ disagree: '- Three is too few.' })), '**Where the advisor disagrees**\n- Three is too few.');
  assert.equal(flagOf(shortBriefing({ bigger: 'demo.4 raises the same limit.' })), '**The bigger picture**\ndemo.4 raises the same limit.');
  assert.equal(flagOf(shortBriefing({ disagree: '- Three is too few.', bigger: '- demo.4 raises it.' })), '**Where the advisor disagrees**\n- Three is too few.\n**The bigger picture**\n- demo.4 raises it.');
});

/** A parsed list as plain nested arrays: each item's text, then its nested lists' items. */
type Tree = (string | Tree)[];
const words = (c: MdInline[]): string => c.map((x) => ('s' in x ? x.s : 'c' in x ? words(x.c) : '\n')).join('');
function tree(blocks: MdBlock[]): Tree {
  return blocks.flatMap((b): Tree => b.t === 'p' ? [words(b.c)] : b.t === 'list' ? [b.items.map(tree)] : []);
}

test("the digest lists a briefing's Action Items under its task, each kind an item of its own with its items nested under it; a one-line flag stays on the task's line", () => {
  const b: DigestBody = {
    tasks: [
      { id: 'demo.1', title: 'Lanes', outcome: 'converged', merged: true, closed: true, pr: null, docs: null,
        briefing: { id: 3, brief: 'TL;DR.', flagged: '**Review judgment calls**\n- Three tries. Accept, or overrule.\n\n**Double-check risks**\n- Watch retries.', url: null } },
      { id: 'demo.3', title: 'Old', outcome: 'converged', merged: true, closed: true, pr: null, docs: null, briefing: { id: 4, brief: null, flagged: 'Is three enough?', url: null } },
    ],
    drift: [], ideas: [], writerWait: [],
  };
  const lines = renderDigest({ id: 4, client: 'acme', day: '2026-12-15', since: 'a', until: 'b' }, b, {});
  assert.match(lines[0]!, /: 2 tasks merged or closed, 2 briefings with something for your judgment\.$/);
  const at = lines.indexOf('Left for your judgment:');
  assert.deepEqual(lines.slice(at + 1, at + 7), [
    '  demo.1:',
    '    - Review judgment calls:',
    '      - Three tries. Accept, or overrule.',
    '    - Double-check risks:',
    '      - Watch retries.',
    '  demo.3: Is three enough?',
  ]);
  // The console reads the Markdown: each kind is an item of the task's, its items nested under it, not under the kind before.
  const md = parseMarkdown(digestMarkdown({ id: 4, client: 'acme', day: '2026-12-15', since: 'a', until: 'b' }, b, {}));
  const h = md.findIndex((x) => x.t === 'h' && words(x.c) === 'Left for your judgment');
  assert.deepEqual(tree([md[h + 1]!]), [[
    ['demo.1:', [['Review judgment calls:', [['Three tries. Accept, or overrule.']]], ['Double-check risks:', [['Watch retries.']]]]],
    ['demo.3: Is three enough?'],
  ]]);
});

test('digest.at is a time of day, with a zone or the machine\'s, or off', () => {
  assert.deepEqual(parseDigestAt('18:00', 'Europe/Berlin'), { minutes: 18 * 60, tz: 'Europe/Berlin' });
  assert.deepEqual(parseDigestAt('7:30 UTC', 'Europe/Berlin'), { minutes: 7 * 60 + 30, tz: 'UTC' });
  assert.equal(parseDigestAt('off', 'UTC'), 'off');
  for (const bad of ['25:00', '18', 'noon', '18:00 Mars/Base']) assert.throws(() => parseDigestAt(bad, 'UTC'), /digest\.at/, bad);
});

test('the page reads the digest as Markdown with the same text the terminal prints: a heading per section, an item per task, and no command for the answers its buttons give', () => {
  const b: DigestBody = {
    tasks: [
      { id: 'demo.1', title: 'Lanes', outcome: 'converged', merged: true, closed: true, pr: { number: 7, url: 'https://github.com/acme/demo/pull/7' }, docs: null, briefing: { id: 3, brief: 'What changed.', flagged: 'Should the default move?', url: 'https://github.com/acme/demo/pull/7#issuecomment-1' } },
      { id: 'demo.2', title: 'Lanes docs', outcome: 'converged', merged: false, closed: true, pr: null, docs: { readers: [] }, briefing: null },
    ],
    drift: [], ideas: [], writerWait: [],
  };
  const md = digestMarkdown({ id: 4, client: 'acme', day: '2026-12-15', since: 'a', until: 'b' }, b, { 'demo.2': 'yes' });
  assert.equal(md, [
    'Digest D4 for workspace acme, 2026-12-15: 2 tasks merged or closed, 1 briefing with something for your judgment.',
    '',
    'It covers a to b.',
    '',
    '## Merged or closed',
    '',
    '- demo.1 "Lanes" merged and closed: PR #7 https://github.com/acme/demo/pull/7',
    '  What changed.',
    '  The briefing: https://github.com/acme/demo/pull/7#issuecomment-1',
    '- demo.2 "Lanes docs" closed (converged)',
    '  Docs for its readers; you said the docs helped: yes',
    '',
    '## Left for your judgment',
    '',
    '- demo.1: Should the default move?',
  ].join('\n'));
});

test("a merge the watcher first sees after the cut it happened before is in the next day's digest, though the task stays open", (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('demo.1', 'demo', '/r', 'feat/demo.1', 'Task demo.1', ?)", w.iso());
  run(w.db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by, state) VALUES ('demo.1', 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'callboard', 'OPEN')", w.iso());
  w.to(0, '17:59');
  const mergedAt = w.iso();
  // The PR merges at 17:59; the watcher still has it open at the 18:00 cut, and sees the merge at 18:01.
  w.to(0, '18:00');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 0);
  w.to(0, '18:01');
  run(w.db, "UPDATE prs SET state = 'MERGED', merged_at = ? WHERE task_id = 'demo.1'", mergedAt);
  w.to(1, '18:00');
  settleDigests(w.c);
  assert.deepEqual(digests(w.db).map((d) => bodyOf(w.db, d.id).tasks.map((x) => [x.id, x.merged, x.closed])), [[['demo.1', true, false]]]);
  w.to(2, '18:00');
  settleDigests(w.c);
  assert.equal(digests(w.db).length, 1, 'and in no later one');
});
