// The commit that closes the journal entry after the PR opened, which
// Callboard checks itself (src/carry.ts): the review's convergence carries
// over to it, it is pushed with no reviewer turn and no second briefing, and
// each view says who checked it. A close that changes anything else is
// reviewed. No session: the exchange is seeded, with fake gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { buildBoard } from '../src/board.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { basicInitiative, fakeGh, inHome, rows, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const ENTRY = 'docs/journal/2026-12-06-x.md';
const entry = (status: string, prs: string, text = 'Results: 3 of 3.\n') => `---\nstatus: ${status}\nupdated: 2026-12-06\nprs: ${prs}\n---\n# X\n\n${text}`;

/** A pair task converged at round 1 with its entry open, its PR body approved, and PR #7 open. */
async function opened(e: Env, converged: (task: string) => void = () => {}): Promise<{ task: string; s: Seeded; gh: FakeGh; reviewed: string }> {
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', 'docs');
  e.git('commit', '-qm', 'Keep a journal');
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededPair(e, task);
  s.converge({ files: [{ file: 'draft.md', text: 'v1\n' }, { file: ENTRY, text: entry('open', '[]') }] });
  const reviewed = e.git('rev-parse', s.branch);
  converged(task);
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  const q = s.askPrBody();
  e.cb('answer', `Q${q.id}`, '--approve');
  await e.tickUntil('the PR', () => rows(e, "SELECT 1 FROM prs WHERE number = 7 AND state = 'OPEN'").length === 1);
  return { task, s, gh, reviewed };
}

const pushed = (e: Env, gh: FakeGh, branch: string) => e.git('ls-remote', gh.remote, `refs/heads/${branch}`).slice(0, 40);
const reviews = (e: Env) => rows(e, "SELECT 1 FROM handoffs WHERE kind IN ('first-review', 're-review', 'catch-up')").length;
/** The console's thread rows of the one task, each with its label. */
function threadTexts(e: Env): string[] {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    const adapter = { name: 'tmux', inspect: () => null, status: () => null, attachCommand: (r: string) => r, sessions: () => new Map() } as unknown as TmuxAdapter;
    return inHome(e.home, () => buildBoard({ db, adapter, out: () => {} })).tasks[0]!.thread.map((r) => `${r.label} ${r.text}`);
  } finally {
    db.close();
  }
}
const ten = (sha: string) => sha.slice(0, 10);

test('a commit that only closes the journal entry is pushed with no reviewer turn and no second briefing, and every view says Callboard checked it', async (t) => {
  const e = setup(t);
  const { task, s, gh, reviewed } = await opened(e);
  const before = { reviews: reviews(e), briefings: rows(e, 'SELECT 1 FROM briefings').length };
  const close = s.commit(ENTRY, entry('shipped', '[7]'), 'Close the journal entry');
  s.submit();
  e.cb('tick');
  assert.equal(reviews(e), before.reviews, 'no reviewer turn');
  await e.tickUntil('the close pushed', () => pushed(e, gh, s.branch) === close);
  assert.equal(rows(e, 'SELECT 1 FROM briefings').length, before.briefings, 'no second briefing');
  assert.equal(rows(e, 'SELECT 1 FROM rounds').length, 1, 'no round is made up for it');
  assert.deepEqual(rows(e, 'SELECT carry, carry_round, carry_from FROM submissions ORDER BY id DESC LIMIT 1').map((r) => ({ ...r as object })), [{ carry: 'journal', carry_round: 1, carry_from: reviewed }]);

  const how = `the journal close ${ten(close)} was checked by Callboard, not by a reviewer`;
  const status = e.cb('status');
  // Its text is approved, so its place in the merge line comes first.
  assert.match(status, new RegExp(`Stage   merging next; review converged at round 1 \\(commit ${ten(reviewed)}\\); ${how}`));
  assert.match(status, new RegExp(`Next    nobody, the review has converged: reviewer round 1 has verdict converged; ${how}`));
  assert.match(e.cb('attention'), new RegExp(`\\[converged\\][\\s\\S]*converged at round 1 \\(commit ${ten(reviewed)}\\) after 1 reviewer round; ${how}; `));
  assert.match(e.cb('log', task), new RegExp(`convergence-carried.*S2: round 1's convergence carries over from ${ten(reviewed)} to ${ten(close)}.*${ENTRY}`));
  assert.ok(threadTexts(e).includes(`S2 closed the journal at ${ten(close)}; checked by Callboard, round 1's convergence carries over`), threadTexts(e).join('\n'));
  assert.match(e.cb('ack', task), /convergence at round 1 acknowledged/);
  assert.equal(rows<{ commit_sha: string }>(e, 'SELECT commit_sha FROM acks')[0]!.commit_sha, close);
});

test('a close that also changes the text, or comes with a note, is reviewed, and the log says why it did not carry over', async (t) => {
  const e = setup(t);
  const { task, s, gh, reviewed } = await opened(e);
  const n = reviews(e);
  s.commit(ENTRY, entry('shipped', '[7]', 'Results: 3 of 3. Merged.\n'), 'Close the journal entry');
  s.submit();
  e.cb('tick');
  assert.equal(reviews(e), n + 1, 'the reviewer has the turn');
  assert.equal(pushed(e, gh, s.branch), reviewed, 'nothing is pushed before the review');
  assert.match(e.cb('log', task), new RegExp(`convergence-not-carried.*S2 goes to review: ${ENTRY} changes outside its frontmatter`));
  assert.doesNotMatch(e.cb('status'), /checked by Callboard/);
  s.review('converged');
  await e.tickUntil('pushed after its review', () => pushed(e, gh, s.branch) === e.git('rev-parse', s.branch));

  // A second close of round 3's convergence, with a note: the author asked for a review.
  s.commit(ENTRY, entry('no-go', '[7]', 'Results: 3 of 3. Merged.\n'), 'Say no-go');
  s.submit({ note: 'please look' });
  e.cb('tick');
  assert.match(e.cb('log', task), /convergence-not-carried.*S3 goes to review: its --note asks for one/);
});

test("the commit that takes a converged docs round's notes keeps the convergence, and the PR opens with it", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const agent = { harness: 'fake', model: '', permission: '' };
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const s = seededPair(e, task);
  // A docs template of the fake harness, with no skills to check.
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('template:plaindocs', ?)").run(JSON.stringify({ author: agent, reviewer: agent, docs: true }));
  db.prepare("UPDATE tasks SET template = 'plaindocs' WHERE id = ?").run(task);
  db.close();
  s.commit('guide.md', '# Guide\n\nOpen teh page.\n', 'Write the guide');
  s.submit();
  s.review('converged', '## Notes\n\n### N1. A typo\n\n```old guide.md\nteh\n```\n\n```new\nthe\n```\n');
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  assert.match(rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'pr-body'")[0]!.prompt, /you may take notes of round 1/);
  const n = reviews(e);
  e.cb('config', 'set', 'notify-command', 'true');
  const early = s.askPrBody().id;
  const pushes = () => rows(e, "SELECT 1 FROM events WHERE kind = 'notify' AND detail LIKE ?", `pushed decision:Q${early}:%`).length;
  e.cb('tick');
  assert.equal(pushes(), 1);
  const taken = s.commit('guide.md', '# Guide\n\nOpen the page.\n', 'Take the typo note');
  s.submit();
  e.cb('tick');
  // A text asked for before the notes were taken describes the docs without them: its author looks at it again.
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', early)[0]!.status, 'waiting');
  assert.match(rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'pr-body' ORDER BY id DESC LIMIT 1")[0]!.prompt, /was written for commit [0-9a-f]{10}, and 1 file of the change differs since \(guide\.md\)/);
  // With delivery off nobody prompts that author: the question comes back for a commit you were not told of, so it is pushed again.
  e.cb('delivery', 'off', 'demo');
  e.cb('tick');
  e.cb('tick');
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', early)[0]!.status, 'open');
  assert.equal(pushes(), 2);
  e.cb('delivery', 'on', 'demo');
  assert.equal(reviews(e), n, 'no reviewer turn');
  assert.match(e.cb('status'), new RegExp(`the commit taking the editor's notes ${ten(taken)} was checked by Callboard, not by a reviewer`));
  assert.ok(threadTexts(e).some((x) => x.startsWith(`S2 took the editor's notes at ${ten(taken)}`)), threadTexts(e).join('\n'));
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  await e.tickUntil('the PR opened on it', () => pushed(e, gh, s.branch) === taken);

  // Once is all: a second commit goes to review.
  s.commit('guide.md', '# Guide\n\nOpen this page.\n', 'Adapt it');
  s.submit();
  e.cb('tick');
  assert.equal(reviews(e), n + 1);
});

test('the prompt to close the journal asks for the quick check only where one can run on the close', async (t) => {
  const prompt = (e: Env) => rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'journal'")[0]?.prompt;
  // Left to CI; recorded; and recorded where the docs class does not name the tests that read it, so nothing builds on the record.
  for (const [checked, tests, quick] of [[false, ['test/a.test.ts'], false], [true, ['test/a.test.ts'], true], [true, undefined, false]] as const) {
    const e = setup(t);
    // A repository whose code needs the full check, and whose docs need the quick one.
    writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node -e 0' } }));
    writeFileSync(join(e.repo, 'check-scope.json'), JSON.stringify({ quick: 'node -e 0 --', classes: [{ name: 'docs', check: 'quick', paths: ['docs/**'], tests }, { name: 'text', check: 'full', paths: ['*.md'] }] }));
    e.git('add', '.');
    e.git('commit', '-qm', 'Declare the checks');
    // The full check of the converged commit, before the PR opens.
    const { task, reviewed } = await opened(e, (task) => {
      if (!checked) return;
      e.git('checkout', '-q', '--detach', 'feat/demo');
      e.cb('check', '--task', task);
      e.git('checkout', '-q', 'main');
    });
    await e.tickUntil('the journal prompt', () => prompt(e) !== undefined);
    assert.equal(/--quick/.test(prompt(e)!), quick, `${reviewed}: ${prompt(e)}`);
    // What the prompt says is what the close needs.
    e.git('checkout', '-q', '--detach', 'feat/demo');
    writeFileSync(join(e.repo, ENTRY), entry('shipped', '[7]'));
    e.git('commit', '-qam', 'Close the journal entry');
    const ran = e.cbRaw({}, 'check', '--task', task, '--quick');
    assert.equal(ran.status === 0, quick, ran.out);
  }
});
