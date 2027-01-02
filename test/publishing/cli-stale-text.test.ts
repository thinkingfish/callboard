// A PR body that comes back after a newer commit converged: its author is
// asked to bring it up to date before the developer is asked to approve it,
// unless the change itself is as it was; and what the developer is told, and
// pushed, when it does come back. No session: tasks converge seeded.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from '../../src/db.ts';
import { execFileSync } from '../../src/spawn.ts';
import { buildBoard } from '../../src/board.ts';
import type { TmuxAdapter } from '../../src/adapters/tmux.ts';
import { basicInitiative, beforeStatement, BIN, cbAsync, cbHere, fakeGh, inHome, rows, savedHome, seededPair, setup, type Env, type FakeGh, type Seeded } from '../helpers.ts';

type Asked = { t: TestContext; e: Env; s: Seeded; id: number; first: string; gh: FakeGh };

const statusOf = (e: Env, id: number) => rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', id)[0]!.status;
const prompts = (e: Env) => rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'pr-body' ORDER BY id").map((h) => h.prompt);
/** Attention's item for the question, with its action, or ''. */
const item = (e: Env) => /^.*\[decision\][\s\S]*?\n {3}→[\s\S]*?(?=\n\s*\n|(?![\s\S]))/m.exec(e.cb('attention'))?.[0] ?? '';
const short = (c: string) => c.slice(0, 10);
const again = (s: Seeded) => { s.submit(); s.review('converged'); };
const pushes = (e: Env, id: number) => rows(e, 'SELECT 1 FROM events WHERE kind = \'notify\' AND detail LIKE ?', `pushed decision:Q${id}:%`).length;

/** What the console's dialog says of the text's age. */
function written(e: Env, id: number): string {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    const adapter = { name: 'tmux', inspect: () => null, status: () => null, attachCommand: (r: string) => r, sessions: () => new Map() } as unknown as TmuxAdapter;
    return inHome(e.home, () => buildBoard({ db, adapter, out: () => {} })).attention.find((i) => i.question?.id === id)?.question?.written ?? '';
  } finally {
    db.close();
  }
}

const cases: { name: string; fn: (a: Asked) => void | Promise<void> }[] = [];
const onAsked = (name: string, fn: (a: Asked) => void | Promise<void>) => cases.push({ name, fn });

onAsked('a changed change: the text goes back to its author, once, with what it was written for, and the developer gets only the new one (I402)', ({ e, s, id, first }) => {
  const next = s.commit('more.md', 'v2\n');
  again(s);
  e.cb('tick');
  assert.equal(statusOf(e, id), 'waiting');
  assert.equal(item(e), '', 'nothing to approve yet');
  assert.equal(prompts(e).length, 2);
  const p = prompts(e)[1]!;
  assert.match(p, new RegExp(`Your PR body \\(Q${id}\\) was written for commit ${short(first)}, and 1 file of the change differs since \\(more\\.md\\)`));
  assert.ok(p.includes(next));
  assert.match(p, /Callboard's copy: \S+\.md/);
  assert.match(e.cbRaw({}, 'answer', `Q${id}`, '--approve').out, new RegExp(`Q${id} waits: its text was written for commit ${short(first)}, and 1 file of the change differs since \\(more\\.md\\)`));
  const now = s.askPrBody('## TL;DR\n\nTwo files now.\n');
  assert.equal(statusOf(e, id), 'withdrawn');
  assert.equal(statusOf(e, now.id), 'open');
  assert.equal(now.commit_sha, next);
  assert.doesNotMatch(item(e), /was written for/);
  e.cb('tick');
  assert.equal(prompts(e).length, 2, 'asked once');
});

onAsked('only the journal changed: the text comes back at once, says so, and is pushed again (I402, I152)', ({ e, s, id, first }) => {
  e.cb('config', 'set', 'notify-command', '');
  e.cb('config', 'set', 'notify-command', 'true');
  const next = s.commit('docs/journal/2026-12-30-demo.md', '---\nstatus: open\n---\n\nResults.\n');
  again(s);
  assert.equal(statusOf(e, id), 'open');
  assert.equal(prompts(e).length, 1);
  assert.match(item(e), new RegExp(`Its text was written for commit ${short(first)}\\. It would now describe ${short(next)}, where only the journal or the base changed`));
  e.cb('tick');
  assert.equal(pushes(e, id), 1);
  e.cb('tick');
  assert.equal(pushes(e, id), 1, 'once for each return');
});

onAsked('only the base was merged in: the change is the same, so the text comes back at once (I402)', ({ e, s, id }) => {
  writeFileSync(join(e.repo, 'elsewhere.md'), 'x\n');
  e.git('add', 'elsewhere.md');
  e.git('commit', '-qm', 'Elsewhere');
  e.git('-C', s.worktree, 'merge', '-q', '--no-edit', 'main');
  again(s);
  assert.equal(statusOf(e, id), 'open');
  assert.equal(prompts(e).length, 1);
});

onAsked('with delivery off nobody prompts the author: the developer gets the text, and is told what it was written for and what differs (I402)', ({ e, s, id, first }) => {
  e.cb('delivery', 'off', 'demo');
  const next = s.commit('more.md', 'v2\n');
  again(s);
  e.cb('tick');
  assert.equal(statusOf(e, id), 'open');
  const says = new RegExp(`Its text was written for commit ${short(first)}\\. It would now describe ${short(next)}, and 1 file of the change differs since \\(more\\.md\\)`);
  assert.match(item(e), says);
  assert.match(written(e, id), says);
});

onAsked('a text the developer edited and approved, whose check is not settled, stays theirs: it never goes back to the author (I402)', ({ e, s, id, first }) => {
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare("INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, purpose, findings, count) VALUES ('acme', ?, ?, 1, 'findings', '2026-01-01', 'edit', '- [wrong] x', 1)").run(id, s.task);
  db.close();
  s.commit('more.md', 'v2\n');
  again(s);
  e.cb('tick');
  assert.equal(statusOf(e, id), 'open');
  assert.equal(prompts(e).length, 1);
  assert.match(item(e), new RegExp(`Its text was written for commit ${short(first)}\\.`));
});

/** The developer approves an edited text, to stay a draft, and the advisor is to check it. */
function approveEdited({ e, id }: Asked, ...more: string[]): void {
  const body = join(e.dir, 'mine.md');
  writeFileSync(body, MINE);
  e.cb('pref', 'set', 'advisor', 'on');
  assert.match(e.cb('answer', `Q${id}`, '--approve', '--draft', '--body', body, ...more), /the advisor checks your body/);
}

/** The advisor finds nothing in the text it checks. */
function findNothing({ e, id }: Asked): void {
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare("INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', '2026-01-01')").run();
  db.prepare("INSERT OR IGNORE INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', '2026-01-01')").run(e.home);
  db.prepare("INSERT OR IGNORE INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')").run(e.home);
  db.prepare("UPDATE advisor_checks SET status = 'waiting', advisor = 'advisor-acme.advisor' WHERE question_id = ? AND purpose = 'edit'").run(id);
  db.close();
  const [k] = rows<{ id: number }>(e, "SELECT id FROM advisor_checks WHERE question_id = ? AND purpose = 'edit'", id);
  assert.equal(e.cbRaw({ CALLBOARD_PARTICIPANT: 'advisor-acme.advisor' }, 'advisor', 'checked', `K${k!.id}`, '--none').status, 0);
  e.cb('tick');
}

/** The developer approves an edited text; then a newer revision goes to review, and only then does the advisor find nothing in the edit. */
function checkedWhileItWaits(a: Asked): void {
  const { e, s, id } = a;
  approveEdited(a);
  s.commit('more.md', 'v2\n');
  s.submit();
  e.cb('tick');
  assert.equal(statusOf(e, id), 'waiting');
  findNothing(a);
  assert.deepEqual([checkOf(e, id), statusOf(e, id)], ['clean null', 'waiting'], 'nothing is approved while the new revision is under review');
}
const MINE = '## TL;DR\n\nThe change, in my words.\n';
const checkOf = (e: Env, id: number) => rows<{ status: string; decision: string | null }>(e, "SELECT status, decision FROM advisor_checks WHERE question_id = ? AND purpose = 'edit'", id).map((k) => `${k.status} ${k.decision}`).join();

onAsked('an approval whose check found nothing while a newer revision was under review comes back to the developer: it says what the check found and how to approve that text, and nothing goes by itself (I402)', (a) => {
  const { e, s, id, first } = a;
  checkedWhileItWaits(a);
  s.review('converged');
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual([checkOf(e, id), statusOf(e, id)], ['clean null', 'open']);
  assert.equal(rows(e, 'SELECT 1 FROM questions WHERE approved_doc IS NOT NULL').length, 0);
  assert.equal(prompts(e).length, 1, 'nor is its author asked');
  // A home whose path has a space, as the developer's may.
  const mine = join(e.dir, 'my home', 'v2-developer.md');
  mkdirSync(join(e.dir, 'my home'));
  writeFileSync(mine, MINE);
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare('UPDATE documents SET path = ? WHERE question_id = ? AND version = 2').run(mine, id);
  db.close();
  for (const text of [item(e), written(e, id)]) {
    assert.match(text, new RegExp(`Its text was written for commit ${short(first)}\\.`));
    assert.match(text, /Your approval was for \w{10}, an older revision than \w{10}, so it does not count for this one: approve again\. The advisor checked your edited text and found nothing\./);
  }
  // Each command as shown, to the end of its line or the next choice, read by a shell.
  const shown = [/^ *→ approve your edited text: (callboard answer .*)\n {5}or read the body in callboard console and press a\n {5}or callboard answer Q\d+ --approve/m.exec(item(e)), /To approve that text now: (callboard answer .*)$/.exec(written(e, id))];
  const args = shown.map((m) => execFileSync('sh', ['-c', `callboard() { printf '%s\\n' "$@"; }\n${m?.[1] ?? 'false'}`], { encoding: 'utf8' }).trimEnd().split('\n'));
  assert.deepEqual(args, [0, 1].map(() => ['answer', `Q${id}`, '--approve', '--draft', '--body', mine, '--commit', short(e.git('rev-parse', s.branch)), '--anyway']));
  e.cb(...args[0]!);
  const [qn] = rows<{ text: string; pr_ready: number }>(e, 'SELECT d.text, x.pr_ready FROM questions x JOIN documents d ON d.id = x.approved_doc WHERE x.id = ?', id);
  assert.deepEqual({ ...qn }, { text: MINE, pr_ready: 0 });
});

const bodies = (e: Env) => rows<{ id: number; status: string; approved_doc: number | null }>(e, "SELECT id, status, approved_doc FROM questions WHERE kind = 'pr-body' ORDER BY id").map((x) => `Q${x.id} ${x.status}${x.approved_doc ? ' approved' : ''}`);
const opened = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr create')).length;
/** The command an item gives to approve again, as a shell reads it. */
const againArgs = (text: string) => {
  const m = /(callboard answer Q\d+ --approve.*)$/m.exec(text);
  return execFileSync('sh', ['-c', `callboard() { printf '%s\\n' "$@"; }\n${m?.[1] ?? 'false'}`], { encoding: 'utf8' }).trimEnd().split('\n');
};

onAsked('an approval does not go for a newer revision that converged before the advisor found nothing in the edit, even one that changes only the journal (I508)', (a) => {
  const { e, s, id, first, gh } = a;
  approveEdited(a, '--comment', 'Thanks');
  const next = s.commit('docs/journal/2026-12-30-demo.md', '---\nstatus: open\n---\n\nResults.\n');
  again(s);
  assert.equal(statusOf(e, id), 'open');
  findNothing(a);
  assert.deepEqual([checkOf(e, id), ...bodies(e)], ['clean null', `Q${id} open`]);
  assert.equal(opened(gh), 0);
  for (const text of [item(e), written(e, id)]) assert.match(text, new RegExp(`your approval was for ${short(first)}, an older revision than ${short(next)}`, 'i'));
  const args = againArgs(written(e, id));
  assert.deepEqual([args.includes('--draft'), args.includes('--comment=Thanks')], [true, true]);
  e.cb(...args);
  e.cb('tick');
  assert.equal(opened(gh), 1);
});

onAsked('an approval that GitHub has not taken yet comes back for a newer revision, with the text, the comment, and the choice, and only the second one opens the PR (I508)', ({ e, s, id, first, gh }) => {
  const body = join(e.dir, 'mine.md');
  writeFileSync(body, MINE);
  gh.failCreate('GraphQL: something went wrong');
  e.cb('answer', `Q${id}`, '--approve', '--draft', '--body', body, '--comment', 'Thanks', '--anyway');
  e.cb('tick');
  assert.deepEqual(bodies(e), [`Q${id} answered approved`]);
  gh.failCreate(null);
  const next = s.commit('more.md', 'v2\n');
  s.submit();
  e.cb('tick');
  const back = id + 1;
  assert.deepEqual(bodies(e), [`Q${id} withdrawn`, `Q${back} waiting`]);
  s.review('converged');
  e.cb('pr', 'retry', s.task);
  e.cb('tick');
  assert.deepEqual(bodies(e), [`Q${id} withdrawn`, `Q${back} open`]);
  assert.equal(opened(gh), 1, 'the one that failed');
  assert.equal(prompts(e).length, 1, 'the text is the developer\'s: its author is not asked to renew it');
  for (const text of [item(e), written(e, back)]) assert.match(text, new RegExp(`your approval was for ${short(first)}, an older revision than ${short(next)}`, 'i'));
  const args = againArgs(written(e, back));
  assert.deepEqual([args[1], args.includes('--draft'), args.includes('--comment=Thanks')], [`Q${back}`, true, true]);
  e.cb(...args);
  e.cb('tick');
  assert.equal(opened(gh), 2);
  const [pr] = rows<{ body_question: number; draft: number }>(e, 'SELECT body_question, draft FROM prs');
  assert.deepEqual({ ...pr }, { body_question: back, draft: 1 });
  assert.deepEqual(rows<{ trigger_key: string }>(e, "SELECT trigger_key FROM handoffs WHERE kind = 'answer' AND status != 'cancelled'").map((h) => h.trigger_key).at(-1), `answer:Q${back}`, 'its author hears of the second approval');
});

onAsked('a revision submitted right after the approval, before any pass: the PR does not open with that approval (I508)', ({ e, s, id, gh }) => {
  e.cb('answer', `Q${id}`, '--approve');
  s.commit('more.md', 'v2\n');
  s.submit();
  e.cb('tick');
  assert.equal(opened(gh), 0);
  s.review('converged');
  e.cb('tick');
  assert.equal(opened(gh), 0);
  assert.deepEqual(bodies(e), [`Q${id} withdrawn`, `Q${id + 1} open`]);
});

onAsked('a newer commit that came in an author round, after findings on the approved one, is a newer revision too (I508)', ({ e, s, id, gh }) => {
  gh.failCreate('GraphQL: something went wrong');
  e.cb('answer', `Q${id}`, '--approve');
  e.cb('tick');
  gh.failCreate(null);
  s.review('findings');
  s.commit('more.md', 'v2\n');
  s.reply('Fixed.');
  s.review('converged');
  e.cb('pr', 'retry', s.task);
  e.cb('tick');
  assert.deepEqual(bodies(e), [`Q${id} withdrawn`, `Q${id + 1} open`]);
  assert.equal(opened(gh), 1, 'the one that failed');
});

/** The journal entry of the change, as a converged revision of its own: the question is open again, for that commit. */
function journalOnly(s: Seeded, text: string): string {
  const commit = s.commit('docs/journal/2026-12-30-demo.md', text);
  again(s);
  return commit;
}

onAsked('an approval whose body is still being read when the question moves to a newer revision is refused, and nothing is recorded (I508)', async ({ e, s, id, first, gh }) => {
  const fifo = join(e.dir, 'body');
  execFileSync('mkfifo', [fifo]);
  const answer = cbAsync(e, 'answer', `Q${id}`, '--approve', '--commit', first, '--body', fifo, '--anyway');
  const body = await open(fifo, 'w'); // once the command reads it, and so has read the question
  const next = journalOnly(s, 'Results.\n');
  assert.equal(statusOf(e, id), 'open');
  await body.writeFile(MINE);
  await body.close();
  const said = await answer;
  assert.notEqual(said.status, 0, said.out);
  assert.match(said.out, new RegExp(`Q${id} is for ${short(next)} now, and was for ${short(first)} when this began: nothing was recorded`));
  e.cb('tick');
  assert.deepEqual(bodies(e), [`Q${id} open`]);
  assert.equal(opened(gh), 0);
});

onAsked('an approval that comes while a pass moves the question to a newer commit keeps the commit it was for, and lapses (I508)', async ({ t, e, s, gh }) => {
  // A text asked for once the PR is open, and the journal closed on top: Callboard carries the convergence to that commit itself.
  const entry = (status: string, prs: string) => `---\nstatus: ${status}\nupdated: 2026-12-30\nprs: ${prs}\n---\n# X\n`;
  e.cb('answer', 'Q1', '--approve');
  await e.tickUntil('the PR', () => rows(e, "SELECT 1 FROM prs WHERE state = 'OPEN'").length === 1);
  const seen = journalOnly(s, entry('open', '[]'));
  await e.tickUntil('the push', () => rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done' AND commit_sha = ?", seen).length === 1);
  const before = gh.view(7).body;
  const { id } = s.askPrBody(MINE);
  const close = s.commit('docs/journal/2026-12-30-demo.md', entry('shipped', '[7]'));
  s.submit();
  let said = '';
  beforeStatement(t, 'UPDATE questions SET text_commit', () => { said = execFileSync(BIN, ['answer', `Q${id}`, '--approve', '--commit', seen], { cwd: e.repo, env: e.env, encoding: 'utf8' }); });
  assert.equal(cbHere(e, 'tick').status, 0);
  assert.match(said, /answered/, 'the pass carried the convergence to the close');
  assert.deepEqual(rows<{ carry: string }>(e, 'SELECT carry FROM submissions WHERE commit_sha = ?', close).map((r) => r.carry), ['journal']);
  e.cb('tick');
  assert.deepEqual(bodies(e), ['Q1 answered approved', `Q${id} withdrawn`, `Q${id + 1} open`]);
  assert.equal(gh.view(7).body, before);
});

onAsked('a check from before its approval\'s commit was kept sends nothing once it finds nothing: the developer is asked to approve again (I508)', (a) => {
  const { e, s, id } = a;
  approveEdited(a);
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare('UPDATE advisor_checks SET commit_sha = NULL').run();
  db.close();
  journalOnly(s, 'Results.\n');
  findNothing(a);
  assert.deepEqual([checkOf(e, id), ...bodies(e)], ['clean null', `Q${id} open`]);
  assert.match(item(e), /Callboard did not keep which revision your approval was for, so it did not go: approve again\. The advisor checked your edited text and found nothing\./);
});

onAsked('a command copied from an item is refused once the question is for another revision than the item showed (I508)', (a) => {
  const { e, s, id } = a;
  const plain = /or (callboard answer Q\d+ --approve[^\n]*)/.exec(item(e))![1]!.replace(/ \[.*?\]/g, '');
  assert.match(plain, / --commit [0-9a-f]{10}/);
  approveEdited(a);
  const second = journalOnly(s, 'Results.\n');
  findNothing(a);
  const copied = againArgs(written(e, id));
  assert.equal(copied[copied.indexOf('--commit') + 1], short(second));
  const third = journalOnly(s, 'More results.\n');
  for (const args of [copied, plain.split(' ').slice(1)]) {
    const r = e.cbRaw({}, ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, new RegExp(`Q${id} is for ${short(third)} now`));
  }
  assert.deepEqual(bodies(e), [`Q${id} open`]);
});

onAsked('an approval that took effect stays: a newer revision, and the merge with main, need no second one (I508)', async ({ e, s, id, gh }) => {
  e.cb('answer', `Q${id}`, '--approve');
  await e.tickUntil('the PR', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  const next = s.commit('more.md', 'v2\n');
  again(s);
  e.cb('tick');
  assert.deepEqual(bodies(e), [`Q${id} answered approved`]);
  assert.equal(opened(gh), 1);
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done' AND commit_sha = ?", next).length, 1);
});

onAsked('the console\'s approval names the commit its form showed, and is refused once the question is for another (I508)', ({ e, s, id, first }) => {
  const next = s.commit('docs/journal/2026-12-30-demo.md', '---\nstatus: open\n---\n\nResults.\n');
  again(s);
  assert.equal(statusOf(e, id), 'open');
  const r = e.cbRaw({}, 'answer', `Q${id}`, '--approve', '--commit', first);
  assert.notEqual(r.status, 0);
  assert.match(r.out, new RegExp(`Q${id} is for ${short(next)} now, and you saw it for ${short(first)}`));
  e.cb('answer', `Q${id}`, '--approve', '--commit', next);
  assert.deepEqual(bodies(e), [`Q${id} answered approved`]);
});

onAsked('a newer text answered with a comment ends the older one for good: after the next convergence the author is asked for a text, and the older question never returns (I402)', ({ e, s, id }) => {
  const newer = s.askPrBody('## TL;DR\n\nThe second text.\n').id;
  e.cb('answer', `Q${newer}`, '--comment', 'wait');
  s.commit('more.md', 'v2\n');
  again(s);
  e.cb('tick');
  assert.deepEqual([statusOf(e, id), statusOf(e, newer)], ['withdrawn', 'answered']);
  assert.equal(item(e), '');
  assert.match(prompts(e).at(-1)!, /draft the PR body and ask the developer to approve it/);
});

test('a PR body asked for approval, then a newer commit converges', async (t: TestContext) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), 'The journal.\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'Keep a journal');
  const s = seededPair(e, task);
  s.converge();
  await e.tickUntil('the PR-body prompt', () => prompts(e).length === 1);
  const first = e.git('rev-parse', s.branch);
  const { id } = s.askPrBody();
  assert.equal(statusOf(e, id), 'open');
  assert.doesNotMatch(item(e), /was written for/);
  const restore = savedHome(t, e);
  for (const x of cases) {
    await t.test(x.name, async (sub) => {
      restore();
      await x.fn({ t: sub, e, s, id, first, gh });
    });
  }
});

test('a text asked for while its commit is under review is that commit\'s: the convergence raises it, and asks its author for nothing (I402)', async (t) => {
  const e = setup(t);
  fakeGh(e, { here: true });
  const s = seededPair(e, basicInitiative(e, { profileDir: e.profile('acme') }));
  s.converge();
  await e.tickUntil('the PR-body prompt', () => prompts(e).length === 1);
  s.commit('more.md', 'v2\n');
  s.submit();
  e.cb('tick');
  const { id } = s.askPrBody();
  assert.equal(statusOf(e, id), 'waiting');
  s.review('converged');
  e.cb('tick');
  assert.equal(statusOf(e, id), 'open');
  assert.equal(prompts(e).length, 1);
});
