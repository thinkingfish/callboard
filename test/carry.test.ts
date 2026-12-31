// Which commits after a convergence Callboard accepts by its own check
// (src/carry.ts), on real git repositories: the one that closes the branch's
// journal entries with its PR's number, and a refusal for each condition it
// can miss. What the exchange makes of either is in test/predict.test.ts and
// test/cli-carry.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { openDb, type DB } from '../src/db.ts';
import { checkCarry, type Offered } from '../src/carry.ts';
import { closeProblem, notesProblem, readNotes } from '../src/core/carry.ts';
import type { Convergence, SubmissionRef } from '../src/core/predict.ts';
import type { Round } from '../src/core/thread.ts';
import { q, run, type TaskRow } from '../src/store.ts';
import { tempDir } from './helpers.ts';

const A = 'docs/journal/a.md';
const E2 = 'docs/journal/é.md';
const entry = (o: { status?: string; updated?: string; prs?: string; more?: string; body?: string } = {}) =>
  `---\nstatus: ${o.status ?? 'open'}\nupdated: ${o.updated ?? '2026-12-01'}\nprs: ${o.prs ?? '[]'}\n${o.more ?? ''}---\n# A\n\n${o.body ?? 'Results: 3 of 3.\n'}`;
const CLOSED = entry({ status: 'shipped', updated: '2026-12-02', prs: '[7]' });

interface World {
  db: DB;
  task: TaskRow;
  repo: string;
  /** The converged commit. */
  tip: string;
  on: Convergence;
  git: (...a: string[]) => string;
  write: (file: string, text: string) => void;
  /** Commits everything in the checkout on the branch; returns the commit. */
  commit: () => string;
  /** The branch back at the converged commit, with a clean checkout. */
  reset: () => void;
}

const at = (commit: string, carried: SubmissionRef[] = []): Convergence => ({ round: { n: 3, commit, role: 'reviewer', verdict: 'converged' } as Round, commit, carried });

/** A branch `feat` whose review converged at round 3 with the given entries on it, and PR #7 open. */
function world(t: TestContext, files: Record<string, string> = { [A]: entry() }, o: { docs?: boolean } = {}): World {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'A change');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  write('docs/journal/README.md', '# Journal\n');
  write('docs/journal/old.md', entry({ body: 'Another effort.\n' }));
  commit();
  git('checkout', '-q', '-b', 'feat');
  write('src.txt', 'the change\n');
  for (const [f, text] of Object.entries(files)) write(f, text);
  const tip = commit();
  const db = openDb(':memory:');
  t.after(() => db.close());
  const when = '2026-12-01T09:00:00.000Z';
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, goal, created_at) VALUES ('demo', 'Demo', 'acme', '', ?)", when);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, template, created_at) VALUES ('demo.1', 'demo', ?, 'feat', 'main', 'T', ?, ?)", repo, o.docs ? 'docs' : null, when);
  run(db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, state) VALUES ('demo.1', 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'OPEN')", when);
  return { db, task: q.task(db, 'demo.1')!, repo, tip, on: at(tip), git, write, commit, reset: () => void git('reset', '-q', '--hard', tip) };
}

const offer = (commit: string, o: Partial<Offered> = {}): Offered => ({ commit, plan: false, rebaseOf: null, note: '', ...o });
const check = (w: World, commit: string, o: Partial<Offered> = {}, on: Convergence | null = w.on) => checkCarry(w.db, w.task, on, offer(commit, o));
const refused = (w: World, commit: string, why: RegExp, o: Partial<Offered> = {}, on: Convergence | null = w.on) => {
  const r = check(w, commit, o, on);
  assert.equal(r.carry, null, `accepted, though ${why}`);
  assert.match(r.carry === null ? r.why : '', why);
};

test('the commit after the converged one that only closes the entries is accepted', (t) => {
  const w = world(t);
  w.write(A, CLOSED);
  const c = w.commit();
  assert.deepEqual(check(w, c), { carry: 'journal', round: 3, from: w.tip, files: [A] });
  // On a commit a carry of notes put it at, too: the parent is what stands.
  assert.equal(check(w, c, {}, { ...at('0'.repeat(40)), commit: w.tip, carried: [{ id: 2, revision: '', commit: w.tip, roundsBefore: 3, carry: { kind: 'notes', round: 3, from: '0'.repeat(40) } }] }).carry, 'journal');
});

test('two entries close in one commit, one with a name git quotes; with that one left open, the commit is reviewed', (t) => {
  const w = world(t, { [A]: entry(), [E2]: entry() });
  w.write(A, CLOSED);
  refused(w, w.commit(), /é\.md is not closed with PR #7/);
  w.reset();
  w.write(A, CLOSED);
  w.write(E2, CLOSED);
  const r = check(w, w.commit());
  assert.deepEqual(r.carry && r.files, [A, E2]);
});

test('a submission that asks a reviewer something, or before a convergence, is reviewed', (t) => {
  const w = world(t);
  w.write(A, CLOSED);
  const c = w.commit();
  refused(w, c, /it is a plan/, { plan: true });
  refused(w, c, /it is a rebase/, { rebaseOf: w.tip });
  refused(w, c, /its --note asks for one/, { note: 'please look' });
  refused(w, c, /had not converged/, {}, null);
  refused(w, c, /already carried over to one journal close/, {}, at(w.tip, [{ id: 2, revision: '', commit: w.tip, roundsBefore: 3, carry: { kind: 'journal', round: 3, from: 'x' } }]));
});

test('without an open PR whose text is approved, the commit is reviewed', (t) => {
  const w = world(t);
  w.write(A, CLOSED);
  const c = w.commit();
  run(w.db, "INSERT INTO draft_prs (repo, number, task_id, url, own, opened_at) VALUES ('acme/demo', 7, 'demo.1', 'u', 1, '2026-12-01T09:00:00.000Z')");
  refused(w, c, /title and body of PR #7 are not approved yet/);
  run(w.db, "UPDATE draft_prs SET approved_at = '2026-12-01T10:00:00.000Z'");
  assert.equal(check(w, c).carry, 'journal');
  run(w.db, "UPDATE prs SET state = 'MERGED'");
  refused(w, c, /no open PR/);
  run(w.db, 'DELETE FROM prs');
  refused(w, c, /no open PR/);
});

test('a second commit, a merge, a commit off the tip, and a replaced one are reviewed', (t) => {
  const w = world(t);
  w.write(A, entry({ status: 'shipped' }));
  const half = w.commit();
  w.write(A, CLOSED);
  const two = w.commit();
  refused(w, two, /its parent is [0-9a-f]{10}, not/);
  refused(w, half, /it is not the tip of feat/);
  w.reset();
  // A merge of main whose tree differs only in the entry.
  w.git('branch', '-f', 'side', 'main');
  w.write(A, CLOSED);
  w.commit();
  const tree = w.git('rev-parse', 'HEAD^{tree}');
  const merge = w.git('commit-tree', tree, '-p', w.tip, '-p', 'side', '-m', 'Merge');
  w.git('reset', '-q', '--hard', merge);
  refused(w, merge, /it is a merge/);
  // A replacement ref that makes the merge read as a plain commit.
  const plain = w.git('commit-tree', tree, '-p', w.tip, '-m', 'Plain');
  w.git('replace', merge, plain);
  assert.equal(w.git('rev-list', '--parents', '-n1', merge).split(' ').length, 2, 'git itself now shows one parent');
  refused(w, merge, /it is a merge/);
});

test("neither a replaced commit nor a graft makes another effort's entry one the branch had changed", (t) => {
  const w = world(t);
  w.write(A, CLOSED);
  w.write('docs/journal/old.md', entry({ status: 'shipped', updated: '2026-12-02', prs: '[7]', body: 'Another effort.\n' }));
  const c = w.commit();
  const other = /old\.md is not an entry the branch had changed/;
  refused(w, c, other);
  // main, as this repository alone sees it, never had old.md: then the branch would seem to add it.
  const main = w.git('rev-parse', 'main');
  w.git('checkout', '-q', '--detach', 'main');
  w.git('rm', '-q', 'docs/journal/old.md');
  const without = w.git('commit-tree', w.git('write-tree'), '-m', 'Without old.md');
  w.git('reset', '-q', '--hard');
  w.git('checkout', '-q', 'feat');
  w.git('replace', main, without);
  assert.match(w.git('diff', '--name-status', 'main', 'feat'), /A\tdocs\/journal\/old\.md/, 'plain git is taken in');
  refused(w, c, other);
  w.git('replace', '-d', main);
  // A graft that gives the converged commit an older parent, from before old.md, moves the fork point back.
  w.git('update-ref', 'refs/heads/older', without);
  const child = w.git('commit-tree', 'main^{tree}', '-p', without, '-m', 'main, after old.md');
  w.git('update-ref', 'refs/heads/main', child);
  mkdirSync(join(w.repo, '.git', 'info'), { recursive: true });
  writeFileSync(join(w.repo, '.git', 'info', 'grafts'), `${w.tip} ${without}\n`);
  assert.equal(w.git('merge-base', 'main', 'feat'), without, 'plain git is taken in');
  assert.equal(check(w, c).carry, null);
});

test('a change beyond modified entries the branch had changed is reviewed', (t) => {
  const w = world(t, { [A]: entry(), 'docs/journal/b.md': entry({ status: 'shipped', prs: '[7]' }) });
  const close = () => w.write(A, CLOSED);
  const cases: [string, () => void, RegExp][] = [
    ['another file', () => w.write('src.txt', 'more\n'), /outside the journal/],
    ['the README', () => w.write('docs/journal/README.md', '# Changed\n'), /README\.md is not an entry the branch had changed/],
    ["another effort's entry", () => w.write('docs/journal/old.md', CLOSED), /old\.md is not an entry the branch had changed/],
    ['a new entry', () => w.write('docs/journal/new.md', CLOSED), /new\.md is added/],
    ['a deleted one', () => rmSync(join(w.repo, 'docs/journal/b.md')), /b\.md is deleted/],
    ['a renamed one', () => renameSync(join(w.repo, 'docs/journal/b.md'), join(w.repo, 'docs/journal/c.md')), /b\.md is deleted|c\.md is added/],
    ['the executable bit', () => chmodSync(join(w.repo, A), 0o755), /a\.md changes its mode/],
    ['a link', () => { rmSync(join(w.repo, A)); symlinkSync('b.md', join(w.repo, A)); }, /a\.md is changed in type/],
  ];
  for (const [, change, why] of cases) {
    w.reset();
    close();
    change();
    refused(w, w.commit(), why);
  }
});

test('what git cannot answer is reviewed, and never throws', (t) => {
  const w = world(t);
  w.write(A, CLOSED);
  const c = w.commit();
  refused(w, 'f'.repeat(40), /could not read it from git/);
  const id = w.git('rev-parse', `${c}:${A}`);
  rmSync(join(w.repo, '.git', 'objects', id.slice(0, 2), id.slice(2)));
  refused(w, c, /could not read it from git/);
  rmSync(w.repo, { recursive: true });
  mkdirSync(w.repo);
  refused(w, c, /could not read it from git/);
});

test("an entry's close may change status, updated, and prs, each to what closes it, and nothing else", () => {
  const ok = (before: string, after: string, pr = 7) => assert.equal(closeProblem(before, after, pr), null);
  const no = (before: string, after: string, why: RegExp, pr = 7) => assert.match(closeProblem(before, after, pr) ?? 'accepted', why);
  const open = entry();
  ok(open, CLOSED);
  ok(open, entry({ status: 'no-go', prs: '[7]' }));
  ok(entry({ prs: '[5]' }), entry({ status: 'shipped', prs: '[5, 7]' }));
  ok(entry({ status: 'shipped', prs: '[5]' }), entry({ status: 'shipped', prs: '[5, 7]' }));
  ok(entry({ prs: '[]  # filled at the close' }), CLOSED);
  ok(entry({ prs: '[]  # filled at the close' }), entry({ status: 'shipped', prs: '[7]  # filled at the close' }));
  ok('---\nstatus: open\n---\n# A\n', '---\nstatus: shipped\nupdated: 2026-12-02\nprs: [7]\n---\n# A\n');

  no(open, entry({ status: 'shipped', prs: '[7]', body: 'Results: 4 of 4.\n' }), /changes outside its frontmatter/);
  no(open, CLOSED.replace(/\n$/, ''), /changes outside its frontmatter/);
  no(open, CLOSED.replaceAll('\n', '\r\n'), /no frontmatter/);
  no(open, CLOSED.replace('Results', 'Results\r'), /changes outside its frontmatter/);
  no(open.replaceAll('\n', '\r\n'), CLOSED.replaceAll('\n', '\r\n'), /no frontmatter/);
  no(open, entry({ status: 'shipped', prs: '[7]', more: 'beta_skills: [pr-guide]\n' }), /beyond status, updated, and prs/);
  no(entry({ more: 'opened: 2026-12-01\n' }), CLOSED, /beyond status, updated, and prs/);
  no(entry({ more: 'a: 1\nb: 2\n' }), entry({ status: 'shipped', prs: '[7]', more: 'b: 2\na: 1\n' }), /beyond status, updated, and prs/);
  no(open, entry({ status: 'shipped', prs: '[7]', more: 'status: open\n' }), /two status: lines/);
  no(open, entry({ status: 'shipped', prs: '[7]', more: 'prs: [9]\n' }), /two prs: lines/);
  no(open, entry({ status: 'shipped  # see below', prs: '[7]' }), /changes the comment on status:/);

  no(open, entry({ status: 'open', prs: '[7]' }), /from status open to open/);
  no(open, entry({ status: 'abandoned', prs: '[7]' }), /from status open to abandoned/);
  no(open, entry({ status: 'Shipped', prs: '[7]' }), /from status open to Shipped/);
  no(entry({ status: 'shipped' }), entry({ status: 'no-go', prs: '[7]' }), /from status shipped to no-go/);
  no(entry({ status: 'parked' }), entry({ status: 'shipped', prs: '[7]' }), /from status parked to shipped/);

  no(open, entry({ status: 'shipped', prs: '[7]', updated: '2026-02-30' }), /not a date/);
  no(open, entry({ status: 'shipped', prs: '[7]', updated: 'today' }), /not a date/);
  no(open, entry({ status: 'shipped', prs: '[7]', updated: '2026-11-30' }), /before 2026-12-01/);

  no(open, entry({ status: 'shipped' }), /prs: \[\], not \[7\]/);
  no(open, entry({ status: 'shipped', prs: '[8]' }), /prs: \[8\], not \[7\]/);
  no(open, entry({ status: 'shipped', prs: '[7, 8]' }), /prs: \[7, 8\], not \[7\]/);
  no(open, entry({ status: 'shipped', prs: '[7, 7]' }), /prs: \[7, 7\], not \[7\]/);
  no(entry({ prs: '[5]' }), entry({ status: 'shipped', prs: '[7]' }), /prs: \[7\], not \[5, 7\]/);
  no(open, entry({ status: 'shipped', prs: '7' }), /not a one-line list/);
  no(entry({ prs: '\n  - 5' }), entry({ status: 'shipped', prs: '[5, 7]' }), /not on one line/);
  no('---\nstatus: open\nprs:\n- 5\n---\n', '---\nstatus: shipped\nprs: [5, 7]\n- 5\n---\n', /not on one line/);
  no('# A\n', CLOSED, /no frontmatter/);
});

// ---- the editor's notes in a converged round of a docs task

const G = 'docs/guide.md';
const R = 'README.md';
const GUIDE = '# Guide\n\n## Read the round\n\nOpen teh page. Then close it.\n\nWait. Wait.\n';
const pair = (file: string, old: string, now: string) => `\`\`\`old ${file}\n${old}\n\`\`\`\n\n\`\`\`new\n${now}\n\`\`\`\n`;
const NOTES = `No findings.\n\n## Notes\n\n### N1. Name the round in the heading and its link\n\nBoth together.\n\n${pair(G, '## Read the round', '## Read round 3')}\n${pair(R, '(docs/guide.md#read-the-round)', '(docs/guide.md#read-round-3)')}\n` +
  `### N2. A typo\n\n${pair(G, 'teh', 'the')}\n### N3. Say it once\n\n${pair(G, 'Wait.', 'Hold.')}\n### N4. Name café\n\n${pair(G, 'close it', 'leave the café')}\n### N5. No exact text\n\nConsider a diagram.\n`;
/** A docs task whose round 3 converged with NOTES. */
function docsWorld(t: TestContext, body = NOTES): World {
  const w = world(t, { [G]: GUIDE, [R]: 'See [it](docs/guide.md#read-the-round).\n', [A]: entry(), 'src.ts': '// teh code\n' }, { docs: true });
  run(w.db, "DELETE FROM prs");
  return { ...w, on: { ...w.on, round: { ...w.on.round, body } } };
}
const took = (...edits: [string, string][]) => edits.reduce((s, [a, b]) => s.replace(a, b), GUIDE);

test("the commit that takes some of a converged docs round's notes, word for word, is accepted, with or without a PR", (t) => {
  const w = docsWorld(t);
  w.write(G, took(['teh', 'the']));
  assert.deepEqual(check(w, w.commit()), { carry: 'notes', round: 3, from: w.tip, files: [G] });
  w.reset();
  w.write(G, took(['## Read the round', '## Read round 3'], ['close it', 'leave the café']));
  w.write(R, 'See [it](docs/guide.md#read-round-3).\n');
  assert.deepEqual(check(w, w.commit()), { carry: 'notes', round: 3, from: w.tip, files: [R, G] });
});

test('notes taken in part, adapted, or beside another change, are reviewed', (t) => {
  const w = docsWorld(t);
  const cases: [string, () => void, RegExp][] = [
    ['adapted text', () => w.write(G, took(['teh', 'this'])), /not exactly notes of round 3/],
    ['a note and more', () => w.write(G, `${took(['teh', 'the'])}More.\n`), /not exactly notes of round 3/],
    ['half a note', () => w.write(G, took(['## Read the round', '## Read round 3'])), /not exactly notes of round 3/],
    ['old text that occurs twice', () => w.write(G, took(['Wait.', 'Hold.'])), /not exactly notes of round 3/],
    ['a file no note names', () => { w.write(G, took(['teh', 'the'])); w.write('docs/other.md', 'x\n'); }, /no note of round 3 names docs\/other\.md/],
    ['the executable bit', () => { w.write(G, took(['teh', 'the'])); chmodSync(join(w.repo, G), 0o755); }, /guide\.md changes its mode/],
    ['a deleted file', () => rmSync(join(w.repo, G)), /guide\.md is deleted/],
  ];
  for (const [what, change, why] of cases) {
    w.reset();
    change();
    refused(w, w.commit(), why);
    assert.ok(what);
  }
  w.reset();
  w.write(G, took(['teh', 'the']));
  const c = w.commit();
  refused(w, c, /its --note asks for one/, { note: 'look' });
  refused(w, c, /already carried over to one commit/, {}, { ...w.on, carried: [{ id: 2, revision: '', commit: w.tip, roundsBefore: 3, carry: { kind: 'notes', round: 3, from: 'x' } }] });
  const merge = w.git('commit-tree', w.git('rev-parse', 'HEAD^{tree}'), '-p', w.tip, '-p', 'main', '-m', 'Merge');
  w.git('reset', '-q', '--hard', merge);
  refused(w, merge, /it is a merge/);
  w.git('reset', '-q', '--hard', c);
  const id = w.git('rev-parse', `${c}:${G}`);
  rmSync(join(w.repo, '.git', 'objects', id.slice(0, 2), id.slice(2)));
  refused(w, c, /could not read it from git/);
});

test('a note on a journal entry, a source file, or a task that is no docs task carries nothing over', (t) => {
  const w = docsWorld(t, `## Notes\n\n### N1. The entry\n\n${pair(A, 'Results: 3 of 3.', 'Results: 3 of 3 runs.')}\n### N2. A comment\n\n${pair('src.ts', 'teh', 'the')}\n`);
  w.write(A, entry({ body: 'Results: 3 of 3 runs.\n' }));
  assert.equal(check(w, w.commit()).carry, null);
  w.reset();
  w.write('src.ts', '// the code\n');
  refused(w, w.commit(), /src\.ts is not a documentation file/);
  const pairTask = world(t, { [G]: GUIDE });
  pairTask.write(G, took(['teh', 'the']));
  refused(pairTask, pairTask.commit(), /outside the journal/, {}, { ...pairTask.on, round: { ...pairTask.on.round, body: NOTES } });
});

test('a note is read only in its form, under Notes, and text in a fence is no heading', () => {
  assert.deepEqual(readNotes(NOTES).map((n) => [n.name, n.pairs.length]), [['N1', 2], ['N2', 1], ['N3', 1], ['N4', 1]]);
  assert.deepEqual(readNotes(`### N1. Not under Notes\n\n${pair(G, 'a', 'b')}`), []);
  assert.deepEqual(readNotes(`## Notes\n\n### N1. x\n\n${pair(G, 'a', 'b')}\n## Questions\n\n### N2. y\n\n${pair(G, 'c', 'd')}`).map((n) => n.name), ['N1']);
  const longer = `## Notes\n\n### N1. x\n\n\`\`\`\`old ${G}\n## Findings\n\`\`\`sh\nls\n\`\`\`\n\`\`\`\`\n\n\`\`\`\`new\n\n\`\`\`\`\n`;
  assert.deepEqual(readNotes(longer), [{ name: 'N1', pairs: [{ file: G, before: '## Findings\n```sh\nls\n```', after: '' }] }]);
  for (const bad of [
    `\`\`\`old ${G}\na\n\`\`\`\n`, '```new\nb\n```\n', `\`\`\`old\na\n\`\`\`\n\`\`\`new\nb\n\`\`\`\n`, `\`\`\`old ${G}\n\n\`\`\`\n\`\`\`new\nb\n\`\`\`\n`,
    `\`\`\`old ${G}\na\n\`\`\`\n\`\`\`text\nx\n\`\`\`\n\`\`\`new\nb\n\`\`\`\n`, `${pair(G, 'a', 'b')}\`\`\`old ${G}\nc\n\`\`\`\n`, `\`\`\`old ${G}\na\n\`\`\`\n\`\`\`new\nb\n`, pair(G, 'a', 'a'),
  ]) assert.deepEqual(readNotes(`## Notes\n\n### N1. x\n\n${bad}`), [], bad);
});

test('which notes a commit took is read from the bytes: each whole, none overlapping, whatever the others say', () => {
  const note = (name: string, ...pairs: [string, string, string][]) => ({ name, pairs: pairs.map(([file, before, after]) => ({ file, before, after })) });
  const took = (before: Record<string, string>, after: Record<string, string>, ...notes: ReturnType<typeof note>[]) => notesProblem(new Map(Object.entries(before)), new Map(Object.entries(after)), notes);
  // Two notes that change the same words: either, not both.
  const two = [note('N1', ['f', 'one two', '1 two']), note('N2', ['f', 'two three', 'two 3'])];
  assert.equal(took({ f: 'one two three' }, { f: '1 two three' }, ...two), null);
  assert.equal(took({ f: 'one two three' }, { f: 'one two 3' }, ...two), null);
  assert.ok(took({ f: 'one two three' }, { f: '1 two 3' }, ...two));
  // Two notes alike in one file: the other file says which was taken.
  const alike = [note('N1', ['f', 'a', 'b']), note('N2', ['f', 'a', 'b'], ['g', 'c', 'd'])];
  assert.equal(took({ f: 'a', g: 'c' }, { f: 'b', g: 'd' }, ...alike), null);
  assert.equal(took({ f: 'a', g: 'c' }, { f: 'b', g: 'c' }, ...alike), null);
  assert.ok(took({ f: 'a', g: 'c' }, { f: 'a', g: 'd' }, ...alike));
  // An old text that overlaps itself occurs twice; a new text that holds the old one is still one change.
  assert.ok(took({ f: 'aaa' }, { f: 'ba' }, note('N1', ['f', 'aa', 'b'])));
  assert.equal(took({ f: 'x y' }, { f: 'x x y' }, note('N1', ['f', 'x', 'x x'])), null);
  // Many notes, and a change that fits none, end soon.
  const many = Array.from({ length: 40 }, (_, i) => note(`N${i}`, ['f', `<${i}>`, `<${i}><${i}>`]));
  const text = many.map((_, i) => `<${i}>`).join('');
  assert.equal(took({ f: text }, { f: text.replace('<7>', '<7><7>') }, ...many), null);
  assert.ok(took({ f: text }, { f: `${text}!` }, ...many));
});

/** demo.1 stacked on demo.2's branch `low`, at its first commit, with a commit of its own that the review converged on; below moves with low(). */
function stacked(t: TestContext): World & { cut: string; low: (change: () => void) => string; rebase: () => string } {
  const w = world(t);
  const { db, git, write, repo } = w;
  git('checkout', '-q', '-b', 'low', 'main');
  write('run.sh', 'echo\n');
  write('list.txt', 'a\nb\nc\nd\ne\nf\ng\nh\n');
  const cut = w.commit();
  git('checkout', '-q', '-B', 'feat');
  write('list.txt', 'a\nb\nc\nd\ne\nf\ng\nmine\n');
  chmodSync(join(repo, 'run.sh'), 0o755);
  const tip = w.commit();
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.2', 'demo', ?, 'low', 'main', 'L', '2026-12-01T09:00:00.000Z')", repo);
  const move = (target: string) => run(db, "INSERT INTO stack_moves (task_id, on_task, target, at) VALUES ('demo.1', 'demo.2', ?, '2026-12-01T09:00:00.000Z')", target);
  move(cut);
  let to = cut;
  return {
    ...w, cut, tip, on: at(tip),
    low(change) {
      git('checkout', '-q', 'low');
      change();
      to = w.commit();
      move(to);
      git('checkout', '-q', 'feat');
      return to;
    },
    rebase() {
      git('rebase', '-q', '--onto', to, cut);
      return git('rev-parse', 'HEAD');
    },
  };
}

test('a clean rebase onto the commit asked for, with its own changes the same, keeps the convergence', (t) => {
  const w = stacked(t);
  w.low(() => w.write('list.txt', 'A\nb\nc\nd\ne\nf\ng\nh\n'));
  const c = w.rebase();
  assert.deepEqual(check(w, c, { rebaseOf: w.tip }), { carry: 'rebase', round: 3, from: w.tip, files: ['list.txt', 'run.sh'] });
  assert.equal(check(w, c).carry, 'rebase', 'without --rebase-of too');
});

test('a rebase is reviewed when anything but what it stands on changed', (t) => {
  const w = stacked(t);
  const next = w.low(() => w.write('list.txt', 'A\nb\nc\nd\ne\nf\ng\nh\n'));
  const c = w.rebase();
  const again = (change: () => void) => {
    w.git('reset', '-q', '--hard', c);
    change();
    return w.git('rev-parse', 'HEAD');
  };
  const as = { rebaseOf: w.tip };
  refused(w, again(() => {
    w.write('more.txt', 'more\n');
    w.git('add', '-A');
    w.git('commit', '-q', '--amend', '--no-edit');
  }), /its files are not what the rebase alone gives/, as);
  refused(w, again(() => void w.git('commit', '-q', '--amend', '-m', 'Another message')), /its commit messages are not the same/, as);
  refused(w, c, /its --note asks for one/, { ...as, note: 'look' });
  refused(w, c, /it rebases \w+, not \w+, where the convergence stands/, { rebaseOf: next });
  refused(w, c, /it is a plan/, { ...as, plan: true });
  // Onto another commit than the one asked for.
  w.git('reset', '-q', '--hard', c);
  w.low(() => w.write('other.txt', 'x\n'));
  refused(w, c, /it does not stand on \w+, which it was to be rebased onto/, as);
});

test('a rebase with a conflict is reviewed, however it was resolved', (t) => {
  const w = stacked(t);
  const to = w.low(() => w.write('list.txt', 'a\nb\nc\nd\ne\nf\ng\ntheirs\n'));
  assert.throws(() => w.rebase());
  w.write('list.txt', 'a\nb\nc\nd\ne\nf\ng\nmine\n');
  w.git('add', '-A');
  w.git('-c', 'core.editor=true', 'rebase', '--continue');
  assert.equal(w.git('merge-base', 'HEAD', 'low'), to);
  refused(w, w.git('rev-parse', 'HEAD'), /conflicts/, { rebaseOf: w.tip });
});

test("a clean rebase that changes the task's own diff is reviewed: a line, or only a mode, that the task below took over", (t) => {
  for (const take of ['line', 'mode'] as const) {
    const w = stacked(t);
    w.low(() => (take === 'mode' ? chmodSync(join(w.repo, 'run.sh'), 0o755) : w.write('list.txt', 'a\nb\nc\nd\ne\nf\ng\nmine\n')));
    refused(w, w.rebase(), /its own changes are not the same/, { rebaseOf: w.tip });
  }
});

test('a rebase of a task that was never stacked is reviewed', (t) => {
  const w = stacked(t);
  w.low(() => w.write('other.txt', 'x\n'));
  const c = w.rebase();
  run(w.db, 'DELETE FROM stack_moves');
  assert.equal(check(w, c, { rebaseOf: w.tip }).carry, null);
});
