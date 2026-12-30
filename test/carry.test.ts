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
import { closeProblem } from '../src/core/carry.ts';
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
