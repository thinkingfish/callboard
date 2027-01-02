// A draft PR opened when the review converges, before the developer approves
// its title and body (pr.draft-at-convergence), and the approval that marks
// it ready, with no session: tasks converge seeded (seededConverged), with
// fake gh and a bare origin. Also a draft anyone else opened: nobody is told
// to merge one.
//
// GitHub answers in this process (fakeGh's here), which starts no gh. Real
// programs run where a test is about them: throughout the first test of a
// draft opened and the console's dialog (gh.real), and wherever an answer is
// lost, held, or not waited for (test/gh-here.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/db.ts';
import { neverDelegated } from '../../src/delegate.ts';
import { mergeWait } from '../../src/view.ts';
import { questionPr } from '../../src/publishing/publish.ts';
import type { QuestionRow } from '../../src/store.ts';
import { basicInitiative, fakeGh, rows, savedHome, seededConverged, seededPair, setup, waitFor, type Env, type FakeGh, type Seeded } from '../helpers.ts';

/** What a converged task's merge waits on, as a delegate's attention has it. */
function waitOf(e: Env, task: string, commit: string): string | undefined {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return mergeWait(db, task, commit);
  } finally {
    db.close();
  }
}

test('a draft PR recorded by hand is not yours to merge until it is marked ready', (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  seededConverged(e, { task });
  const commit = e.git('rev-parse', 'feat/demo');
  gh.pr(5, { head: commit, checks: 'passing', headRef: 'feat/demo' });
  gh.set(5, { isDraft: true });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #5 draft · checks passing/);
  assert.equal(waitOf(e, task, commit), 'PR #5, a draft, to be marked ready (gh pr ready https://github.com/acme/demo/pull/5), then your merge of it');
  gh.set(5, { isDraft: false });
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #5 open · checks passing/);
  assert.equal(waitOf(e, task, commit), 'your merge of PR #5');
});

test("the Check line of a draft says first that it is not to merge yet", (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { check: 'true' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Add a check');
  seededConverged(e, { task });
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo' });
  gh.set(5, { isDraft: true });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('tick');
  assert.match(e.cb('status'), /Check {3}Not to merge yet: PR #5 is a draft \(to mark it ready: gh pr ready https:\/\/github\.com\/acme\/demo\/pull\/5\)\. /);
  gh.set(5, { isDraft: false });
  e.cb('tick');
  assert.match(e.cb('status'), /Check {3}/);
  assert.doesNotMatch(e.cb('status'), /Not to merge yet/);
});

const DRAFTS = 'pr.draft-at-convergence';

test('the setting is a workspace\'s or a repository\'s, never global or an initiative\'s; a repository\'s off goes before its workspace\'s on; status says what it does and where it came from', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  for (const layer of [[], ['--initiative', 'demo']]) {
    const r = e.cbRaw({}, 'pref', 'set', ...layer, DRAFTS, 'on');
    assert.notEqual(r.status, 0);
    assert.match(r.out, /pr\.draft-at-convergence is set only on a workspace or repo layer: it makes work public before you approve its text/);
  }
  seededPair(e, task);
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  assert.match(e.cb('status'), /PR {6}none yet: Callboard opens a draft once the review converges \(pr\.draft-at-convergence, workspace acme\)/);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  e.cb('pref', 'unset', '--repo', e.repo, DRAFTS);
  assert.match(e.cb('status'), /workspace acme\)/);
  e.cb('delivery', 'off', 'demo');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/, 'with delivery off, Callboard only predicts');
});

const PLACEHOLDER = 'Callboard opened this draft when the review of its commits converged, so that CI can run. ' +
  'The title and description are placeholders until the maintainer approves them. Please do not merge it yet.';

/** A pair task with its worktree made and delivery on, fake gh, and drafts at convergence on for its workspace (unless off is asked). */
function drafting(e: Env, o: { off?: true } = {}): { task: string; gh: FakeGh; s: Seeded } {
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  if (!o.off) e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  return { task, gh, s: seededPair(e, task) };
}

/** The commit feat/demo is at where origin pushes, or null. */
function onOrigin(e: Env, gh: FakeGh, branch = 'feat/demo'): string | null {
  try {
    return e.git('--git-dir', gh.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  } catch {
    return null;
  }
}

const creates = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr create'));
const draftOpen = (e: Env) => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1;

/** The home of demo.1 with its draft open: before its PR-body question ('open'), or with that before the developer ('asked'), where q is its id. */
type Drafted = ReturnType<typeof drafting> & { e: Env; q: number; head: string };
const onDrafts: { from: 'open' | 'asked'; name: string; fn: (d: Drafted, t: TestContext) => void | Promise<void> }[] = [];

/** A test that starts from a draft open. All of them run in one home, at the end of the file, each from the same saved state of it. */
function onDraft(from: 'open' | 'asked', name: string, fn: (d: Drafted, t: TestContext) => void | Promise<void>): void {
  onDrafts.push({ from, name, fn });
}

test('a converged review is pushed and opened as a draft whose text gives nothing of the task away; a later converged commit goes to it, an unconverged one does not', async (t) => {
  const e = setup(t);
  const { task, gh, s } = drafting(e);
  gh.real();
  s.commit('draft.md', 'v1\n');
  s.submit();
  e.cb('tick');
  assert.equal(onOrigin(e, gh), null, 'nothing is pushed before the review converges');
  s.review('converged');
  await e.tickUntil('the draft', () => draftOpen(e));
  assert.deepEqual(creates(gh), [`pr create --repo acme/demo --base main --head feat/demo --title Draft: feat/demo --body ${PLACEHOLDER} --draft`]);
  assert.equal(onOrigin(e, gh), e.git('rev-parse', 'feat/demo'));
  assert.equal(gh.view(7)['isDraft'], true);
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #7 draft · title and body not approved yet/);
  assert.match(e.cb('status'), /Not to merge yet: you have not approved the title and body of PR #7, a draft\./);

  const first = onOrigin(e, gh);
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('findings');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), first, 'an unconverged commit stays here');
  const next = s.commit('draft.md', 'v3\n');
  s.reply('1. fixed');
  s.review('converged');
  await e.tickUntil('the push', () => onOrigin(e, gh) === next);
  assert.equal(creates(gh).length, 1);
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE task_id = ? AND status = 'failed'", task).length, 0);
});

test('nothing is published before an approval when the setting is off, delivery is off, the task is parked, or only a plan converged', (t) => {
  const e = setup(t);
  const { task, gh, s } = drafting(e, { off: true });
  const quiet = (why: string) => {
    for (let i = 0; i < 2; i++) e.cb('tick');
    assert.equal(onOrigin(e, gh), null, why);
    assert.deepEqual(creates(gh), [], why);
  };
  s.converge();
  quiet('the setting is off');
  // On afterwards: what had converged is not published, and status promises nothing.
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  quiet('it converged before the setting was on');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  s.commit('plan.md', 'a plan\n');
  s.submit({ plan: true });
  s.review('converged');
  quiet('a plan is not what the PR is for');
  e.cb('delivery', 'off', 'demo');
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  quiet('with delivery off, Callboard only predicts');
  // Parked, as callboard park records it for a task whose sessions ran.
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare("UPDATE tasks SET parked_at = '2026-12-01T09:00:00.000Z', parked_how = 'park' WHERE id = ?").run(task);
  db.close();
  e.cb('delivery', 'on', 'demo');
  quiet('a parked task is set aside');
});

test('removing a repository\'s off publishes nothing that converged under it; the next convergence opens the draft', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  s.converge();
  e.cb('pref', 'unset', '--repo', e.repo, DRAFTS);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
  assert.deepEqual(creates(gh), []);
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => draftOpen(e));
});

/** Points origin at another GitHub repository; a push there would reach the same bare one, so onOrigin sees it. */
function repoint(e: Env, gh: FakeGh, name: string): void {
  const url = `https://github.com/acme/${name}.git`;
  e.git('config', '--add', `url.${gh.remote}.pushInsteadOf`, url);
  e.git('remote', 'set-url', 'origin', url);
}

test('a review that converges after origin changed publishes nothing early, whichever layer allows it; once you confirm, the next convergence does', async (t) => {
  const e = setup(t);
  const { task, gh, s } = drafting(e);
  e.cb('tick');
  repoint(e, gh, 'elsewhere');
  s.converge();
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
  assert.match(e.cb('status', task), /no draft at convergence: .*origin was github\.com\/acme\/demo and is now github\.com\/acme\/elsewhere.*callboard pref confirm --workspace acme --repo/);
  e.cb('pref', 'confirm', '--repo', e.repo);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null, 'that round converged while nothing was allowed');
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => draftOpen(e));
});

test('a round allowed at the old address is not published at the new one, whichever layer allowed it, until the developer sets the new one', async (t) => {
  for (const layer of ['--repo', '--workspace'] as const) {
    const e = setup(t);
    const { gh, s } = drafting(e, { off: true });
    e.cb('pref', 'set', layer, layer === '--repo' ? e.repo : 'acme', DRAFTS, 'on');
    e.cb('tick');
    repoint(e, gh, 'elsewhere');
    s.converge();
    e.cb('tick');
    // As if the round had been seen just before origin changed.
    const db = openDb(join(e.home, 'callboard.db'));
    db.prepare('UPDATE rounds SET draft_ok = 1').run();
    db.close();
    for (let i = 0; i < 3; i++) e.cb('tick');
    assert.equal(onOrigin(e, gh), null, layer);
    // Nothing but the origin held it.
    e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'on');
    await e.tickUntil('the push', () => onOrigin(e, gh) !== null);
  }
});

test("a repository's off does not become its workspace's on when origin changes", (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  repoint(e, gh, 'elsewhere');
  s.converge();
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
});

onDraft('open', 'the setting turned off again stops the pushes to a draft not approved yet, and leaves the draft', async ({ e, gh, s }) => {
  const first = onOrigin(e, gh);
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'off');
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), first);
  assert.match(e.cb('status'), /PR #7 draft/);
});

test('a private name in a commit, or in the branch name the draft would carry, holds the push and the draft', (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  e.cb('pref', 'set', 'privacy.names', 'orchardco');
  s.converge({ files: [{ file: 'draft.md', text: 'for OrchardCo\n', message: 'Draft' }] });
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
  assert.deepEqual(creates(gh), []);
  assert.match(e.cb('attention'), /\[private-name\]/);
  // The name on a later list, held by the branch alone.
  const e2 = setup(t);
  const two = drafting(e2);
  e2.cb('pref', 'set', 'privacy.names', 'demo');
  two.s.converge();
  for (let i = 0; i < 2; i++) e2.cb('tick');
  assert.equal(onOrigin(e2, two.gh), null);
  assert.deepEqual(creates(two.gh), []);
});

test('a draft whose answer was lost is found by its text and not opened again; one GitHub refused waits for a retry, also when a newer commit converges', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  gh.failCreate('GraphQL: Draft pull requests are not supported in this repository.');
  s.converge();
  await e.tickUntil('the refusal', () => /\[publish\]/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /Callboard could not open a draft PR for feat\/demo: GraphQL: Draft pull requests are not supported in this repository\.\. It tries again only when you ask/);
  assert.match(e.cb('attention'), /→ fix the cause\n {5}then callboard pr retry demo\.1\n {5}or turn drafts off: callboard pref set --repo [^\n]* pr\.draft-at-convergence off/);
  assert.doesNotMatch(e.cb('attention'), /gh pr create/, 'a PR opened by hand would not wait for the approval');
  const next = s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the newer commit pushed', () => onOrigin(e, gh) === next);
  e.cb('tick');
  assert.equal(creates(gh).length, 1, 'not opened again by itself');
  gh.failCreate(null);
  gh.lose('create');
  e.cb('pr', 'retry', 'demo.1');
  await e.tickUntil('the draft found', () => draftOpen(e));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(creates(gh).length, 2);
  assert.match(e.cb('status'), /PR #7 draft · title and body not approved yet/);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});

/** Runs one statement on the test home's database. */
function write(e: Env, sql: string, ...params: (string | number | null)[]): void {
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare(sql).run(...params);
  db.close();
}

/** The open PR-body question, asked as Callboard's prompt says; its id. */
async function asked(e: Env, s: Seeded): Promise<number> {
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  return s.askPrBody().id;
}

const handoffs = (e: Env, kind: string) => rows<{ prompt: string }>(e, 'SELECT prompt FROM handoffs WHERE kind = ? ORDER BY id', kind);

test('with the draft open the author is still asked for the PR body, and hears of failing checks; the journal close and the briefing wait for the approval', async (t) => {
  const e = setup(t);
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', 'docs');
  e.git('commit', '-qm', 'Keep a journal');
  const { task, gh, s } = drafting(e);
  s.converge({ files: [{ file: 'docs/journal/2026-12-06-x.md', text: '---\nstatus: open\nprs: []\n---\n# X\n', message: 'Do X' }] });
  await e.tickUntil('the draft', () => draftOpen(e));
  const head = e.git('rev-parse', 'feat/demo');
  write(e, `INSERT INTO briefings (task_id, round, commit_sha, client, status, text, created_at, written_at, depth, audience) VALUES (?, 1, ?, 'acme', 'written', ?, '2026-12-01T09:00:00.000Z', '2026-12-01T09:30:00.000Z', 'normal', 'pr')
    ON CONFLICT (task_id, round) DO UPDATE SET status = 'written', reason = NULL, text = excluded.text, written_at = excluded.written_at, depth = excluded.depth, audience = excluded.audience`, task, head, '## Why it exists\nIt does.\n');
  gh.pr(7, { head, checks: 'failing', headRef: 'feat/demo' });
  const q = await asked(e, s);
  const prompt = handoffs(e, 'pr-body')[0]!.prompt;
  assert.match(prompt, /PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) is open as a draft with placeholder text: Callboard pushed the reviewed commits to it\./);
  assert.match(prompt, /add commits to it, and do not amend or rebase the ones pushed, since Callboard never force-pushes\./);
  assert.doesNotMatch(prompt, /No PR is open yet/);
  assert.equal(handoffs(e, 'checks').length, 1, 'the author hears of the failure before the approval');
  assert.equal(handoffs(e, 'journal').length, 0);
  assert.equal(gh.comments(7).length, 0, 'the briefing waits');
  assert.match(e.cb('briefing', 'show', task), /goes on PR #7 only if your approval of its text names it/);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`Q${q} [\\s\\S]*PR #7 is open as a draft with placeholder text \\(checks failing\\): \\S+ Approving marks it ready for review, unless you add --draft\\.`));
  assert.match(e.cbRaw({}, 'pr', 'restore', task).out, /you have not approved a title and body for .*PR #7 yet; approve them first: callboard answer Q/);
  assert.match(e.cbRaw({}, 'pr', 'keep', task).out, /you have not approved a title and body for .*PR #7 yet/);

  e.cb('answer', `Q${q}`, '--approve', '--briefing', 'B1');
  await e.tickUntil('the approved text', () => gh.view(7).title === 'Change feat/demo');
  await e.tickUntil('the briefing', () => gh.comments(7).length === 1);
  await e.tickUntil('the journal prompt', () => handoffs(e, 'journal').length === 1);
  assert.match(gh.view(7).body!, /The change on feat\/demo\./);
  assert.doesNotMatch(e.cb('status'), /not approved yet/);
  assert.equal(creates(gh).length, 1);
});

onDraft('open', 'the author recording another PR and then the draft again leaves the draft unapproved, held, and its body still asked for', async ({ e, task, gh, s }) => {
  gh.pr(8, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo' });
  for (const n of [8, 7]) e.cb('pr', '--task', task, '--url', `https://github.com/acme/demo/pull/${n}`, '--as', 'fake-author');
  e.cb('tick');
  assert.match(e.cb('status'), /PR #7 draft · title and body not approved yet/);
  assert.match(e.cb('status'), /Not to merge yet: you have not approved the title and body of PR #7/);
  await asked(e, s);
  assert.equal(waitOf(e, task, e.git('rev-parse', 'feat/demo')), undefined);
});

onDraft('open', 'close leaves the draft open and says how to close it; a PR that may be someone else\'s is not named', async ({ e, task, gh, s }, t) => {
  assert.match(e.cb('close', task), /PR #7 stays open on GitHub as a draft with placeholder text; to close it: gh pr close https:\/\/github\.com\/acme\/demo\/pull\/7/);
  assert.ok(!gh.calls().some((c) => c.startsWith('pr close')));
  assert.equal(gh.view(7)['state'], 'OPEN');

  // A create that failed while someone opened a ready PR from the same branch.
  const e2 = setup(t);
  const two = drafting(e2);
  two.gh.lose('create');
  two.gh.hold('pr list --repo acme/demo --head feat/demo --base main --state all --limit 100 --json number,url');
  e2.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  two.s.converge();
  // The fake gh logs the call, writes the PR, which would replace what is set here, and only then removes the file that loses the call.
  await e2.tickUntil('the create', () => creates(two.gh).length === 1 && !existsSync(join(e2.env['FAKE_GH_DIR']!, 'lose')));
  two.gh.set(7, { title: 'Mine', body: 'By a collaborator', isDraft: false });
  two.gh.hold(null);
  e2.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  await e2.tickUntil('the failure', () => /\[publish\]/.test(e2.cb('attention')));
  assert.match(e2.cb('attention'), /PR #7 was opened from feat\/demo since, and Callboard cannot tell that it is its own/);
  assert.match(e2.cb('attention'), /→ if it is the task's PR, record it: callboard pr --task demo\.1 --url https:\/\/github\.com\/acme\/demo\/pull\/7\n/);
  assert.doesNotMatch(e2.cb('close', two.task), /PR #7|gh pr close/);
  // Recorded, it counts as unapproved, whoever opened it.
  e2.cb('reopen', two.task);
  e2.cb('pr', '--task', two.task, '--url', 'https://github.com/acme/demo/pull/7');
  await e2.tickUntil('its poll', () => rows(e2, 'SELECT 1 FROM prs WHERE polled_at IS NOT NULL').length === 1);
  assert.match(e2.cb('status'), /PR #7 open · title and body not approved yet/);
  assert.doesNotMatch(e2.cb('close', two.task), /gh pr close/, 'nor is it said to be a draft Callboard left');
});

onDraft('open', 'a draft merged before you approved its text says so, and its open question goes', async ({ e, gh, s }) => {
  const q = await asked(e, s);
  gh.pr(7, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo', state: 'MERGED', mergeCommit: e.git('rev-parse', 'feat/demo') });
  await e.tickUntil('the merge', () => /\[merged\]/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /PR #7 \([^)]*\) merged as [0-9a-f]{10}, before you approved its title and body\./);
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', q)[0]!.status, 'withdrawn');
});

const readies = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr ready'));
const edits = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr edit'));
const ticks = (e: Env, n = 3) => { for (let i = 0; i < n; i++) e.cb('tick'); };

onDraft('asked', 'approving sets the text on the draft, then marks it ready; a PR someone turns back into a draft stays one', async ({ e, task, gh, q, head }) => {
  e.cb('answer', `Q${q}`, '--approve');
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  const order = gh.calls().filter((c) => /^pr (edit|ready)/.test(c)).map((c) => c.split(' ')[1]);
  assert.deepEqual(order, ['edit', 'ready']);
  assert.equal(gh.view(7).title, 'Change feat/demo');
  ticks(e);
  assert.match(e.cb('status'), /PR {6}PR #7 open/);
  assert.equal(waitOf(e, task, head), 'your merge of PR #7');
  gh.set(7, { isDraft: true });
  ticks(e, 4);
  assert.equal(readies(gh).length, 1);
  assert.match(e.cb('status'), /PR {6}PR #7 draft/);
  assert.equal(waitOf(e, task, head), 'PR #7, a draft, to be marked ready (callboard pr ready demo.1), then your merge of it');
});

onDraft('asked', 'a PR marked ready on GitHub in the pass that sets the approved text settles the request: turned back into a draft, it stays one', async ({ e, gh, q }) => {
  e.cb('answer', `Q${q}`, '--approve');
  gh.set(7, { isDraft: false });
  e.cb('tick');
  assert.equal(edits(gh).length, 1, 'that pass read the PR ready, then set the text');
  gh.set(7, { isDraft: true });
  ticks(e, 4);
  assert.deepEqual(readies(gh), []);
  assert.equal(gh.view(7)['isDraft'], true);
  assert.match(e.cb('status'), /PR {6}PR #7 draft/);
});

for (const x of [{ body: 'Their changes.\n' }, { title: 'Their title' }] as const) {
  onDraft('asked', `a placeholder ${'title' in x ? 'title' : 'body'} someone changed before the first approval is not overwritten: both texts are shown, and pr restore puts yours there`, async ({ e, task, gh, q, head }) => {
    gh.set(7, x);
    e.cb('answer', `Q${q}`, '--approve');
    await e.tickUntil('the item', () => /\[pr-body-edited\]/.test(e.cb('attention')) || edits(gh).length > 0);
    ticks(e);
    assert.deepEqual(edits(gh), []);
    assert.deepEqual(readies(gh), []);
    assert.match(e.cb('attention'), 'title' in x ? /\+ Their title/ : /\+ Their changes\./);
    assert.equal(waitOf(e, task, head), undefined, 'not to merge yet');
    // A retry is no way past it.
    e.cbRaw({}, 'pr', 'retry', task);
    ticks(e);
    assert.deepEqual(edits(gh), []);
    e.cb('pr', 'restore', task);
    await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    assert.equal(gh.view(7).title, 'Change feat/demo');
    assert.match(String(gh.view(7).body), /The change on feat\/demo\./);
  });
}

const URL7 = 'https://github.com/acme/demo/pull/7';
const recordOf = (e: Env, task: string) => rows<{ number: number }>(e, 'SELECT number FROM prs WHERE task_id = ?', task).map((r) => r.number);
/** What attention says of a record of demo.1's draft that Callboard took from demo.2. */
const TAKEN = /\[signal-rejected\][^\n]*\n[^\n]*PR #7 is not demo\.2's: Callboard opened it as a draft for demo\.1/;

/** A second pair task in the same repository, its author's worktree made. */
function second(e: Env): Seeded {
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/second', '--title', 'Second');
  return seededPair(e, 'demo.2');
}

onDraft('asked', 'another task cannot record the draft Callboard opened for this one, until its approved text is on it; then recording it hands the PR over, and changes nothing on it', async ({ e, gh, q }) => {
  second(e);
  e.cb('pr', '--task', 'demo.2', '--url', URL7);
  e.cb('tick');
  assert.deepEqual(recordOf(e, 'demo.2'), []);
  assert.match(e.cb('attention'), /pr for demo\.2: PR #7 is the draft Callboard opened for demo\.1, whose title and body you have not approved/);
  e.cb('answer', `Q${q}`, '--approve');
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  e.cb('pr', '--task', 'demo.2', '--url', URL7);
  ticks(e);
  assert.deepEqual(recordOf(e, 'demo.2'), [7]);
  assert.equal(rows<{ recorded_by: string | null }>(e, "SELECT recorded_by FROM prs WHERE task_id = 'demo.2'")[0]!.recorded_by, null, 'not as one Callboard opened for it');
  assert.match(String(gh.view(7).body), /The change on feat\/demo\./);
});

for (const by of ['callboard', 'manual'] as const) {
  onDraft('asked', `a record another task has of the draft goes: that task publishes its own work, and neither its approval nor the draft's merge crosses over (${by} record)`, async ({ e, task, gh, q }) => {
    gh.set(7, { body: 'Their changes.\n' });
    e.cb('answer', `Q${q}`, '--approve');
    await e.tickUntil('the item', () => /\[pr-body-edited\]/.test(e.cb('attention')));
    const approval = () => rows(e, 'SELECT approved_doc, title FROM questions WHERE id = ?', q);
    const approved = approval();
    const two = second(e);
    write(e, "INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by, body_question) VALUES ('demo.2', ?, 'acme/demo', 7, '2026-01-01T00:00:00.000Z', ?, ?)",
      URL7, by === 'callboard' ? 'callboard' : null, by === 'callboard' ? q : null);
    ticks(e);
    assert.deepEqual(recordOf(e, 'demo.2'), []);
    assert.match(e.cb('attention'), TAKEN);
    assert.match(e.cb('attention'), /once PR #7 carries the title and body you approve for demo\.1, callboard pr --task demo\.2 --url https:\/\/github\.com\/acme\/demo\/pull\/7 hands it over/);
    // Its own review opens its own PR, and its own approval goes there.
    gh.createNumber(9);
    two.commit('second.md', 'v1\n');
    two.submit();
    two.review('converged');
    await e.tickUntil('its own draft', () => recordOf(e, 'demo.2')[0] === 9);
    const own = two.askPrBody('## TL;DR\n\nThe second change.\n');
    e.cb('answer', `Q${own.id}`, '--approve');
    await e.tickUntil('its text', () => gh.view(9).body === '## TL;DR\n\nThe second change.\n');
    assert.deepEqual(approval(), approved);
    assert.equal(gh.view(7).body, 'Their changes.\n');
    e.cb('pr', 'restore', task);
    await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    ticks(e);
    assert.match(String(gh.view(7).body), /The change on feat\/demo\./);
    // The first task's PR merges: that finishes the first task alone.
    e.cb('ack', 'demo.2');
    gh.set(7, { state: 'MERGED', mergedAt: '2026-12-28T00:00:00Z', mergeCommit: { oid: e.git('rev-parse', 'feat/demo') } });
    ticks(e, 4);
    assert.deepEqual(rows<{ task_id: string }>(e, "SELECT task_id FROM handoffs WHERE kind = 'pr-merged'").map((h) => h.task_id), ['demo.1']);
    assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id = 'demo.2' AND closed_at IS NULL").length, 1);
    assert.doesNotMatch(e.cb('attention'), /\[merged\][^\n]*demo\.2/);
  });
}

onDraft('asked', "a merge of the draft does not finish a task that had it on record, whatever that task's own PR", async ({ e, gh }) => {
  const two = second(e);
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'off');
  two.commit('second.md', 'v1\n');
  two.submit();
  two.review('converged');
  ticks(e);
  e.cb('ack', 'demo.2');
  write(e, "INSERT INTO prs (task_id, url, repo, number, recorded_at) VALUES ('demo.2', ?, 'acme/demo', 7, '2026-01-01T00:00:00.000Z')", URL7);
  gh.set(7, { state: 'MERGED', mergedAt: '2026-12-28T00:00:00Z', mergeCommit: { oid: e.git('rev-parse', 'feat/demo') } });
  ticks(e, 4);
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id = 'demo.2' AND closed_at IS NULL").length, 1);
  assert.deepEqual(rows(e, "SELECT 1 FROM handoffs WHERE task_id = 'demo.2' AND kind = 'pr-merged'"), []);
  assert.doesNotMatch(e.cb('attention'), /\[merged\][^\n]*demo\.2/);
});

test('another task that recorded the PR while the answer to its create was lost loses the record once Callboard finds the PR is its draft', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  second(e);
  gh.lose('create');
  gh.hold('pr list --repo acme/demo --head feat/demo --base main --state all --limit 100 --json number,url');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  s.converge();
  await e.tickUntil('the create', () => creates(gh).length === 1);
  e.cb('pr', '--task', 'demo.2', '--url', URL7);
  await e.tickUntil("the other task's record", () => recordOf(e, 'demo.2')[0] === 7);
  gh.hold(null);
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  await e.tickUntil('the draft', () => recordOf(e, 'demo.1')[0] === 7);
  assert.deepEqual(recordOf(e, 'demo.2'), [], 'in the same pass');
  assert.match(e.cb('attention'), TAKEN);
});

onDraft('asked', 'a newer approval goes over the text of the one before it, whose edit arrived though its answer was lost', async ({ e, gh, s, q }) => {
  e.cb('config', 'set', 'pr-poll', '3600');
  ticks(e);
  gh.lose('edit-before');
  e.cb('answer', `Q${q}`, '--approve');
  await e.tickUntil('the failure', () => /\[publish\]/.test(e.cb('attention')));
  gh.set(7, { title: 'Change feat/demo', body: '## TL;DR\n\nThe change on feat/demo.\n\n## Summary\n\nMore.\n' });
  const newer = s.askPrBody('## TL;DR\n\nA newer body.\n');
  e.cb('answer', `Q${newer.id}`, '--approve');
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  assert.equal(gh.view(7).body, '## TL;DR\n\nA newer body.\n');
});

onDraft('asked', 'the approved text set by hand after a failed edit, as [publish] offers, counts: the item goes and the PR is marked ready with no retry', async ({ e, gh, q }) => {
  gh.lose('edit-before');
  e.cb('answer', `Q${q}`, '--approve');
  await e.tickUntil('the failure', () => /\[publish\]/.test(e.cb('attention')));
  gh.set(7, { title: 'Change feat/demo', body: '## TL;DR\n\nThe change on feat/demo.\n\n## Summary\n\nMore.\n' });
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  assert.equal(edits(gh).length, 1, 'Callboard sent no other edit');
  ticks(e);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]|\[pr-body-edited\]/);
  assert.doesNotMatch(e.cb('status'), /not approved yet/);
});

onDraft('asked', '--draft sets the text and keeps the draft; a newer body leaves it one; pr ready, or a newer approval with --ready, marks it ready; --draft on a ready PR is refused', async ({ e, task, gh, s, q }) => {
  assert.match(e.cbRaw({}, 'pr', 'ready', task).out, new RegExp(`you have not approved a title and body for demo\\.1's PR #7 yet; approve them first: callboard answer Q${q} --approve`));
  assert.match(e.cbRaw({}, 'answer', `Q${q}`, '--approve', '--ready', '--draft').out, /--ready and --draft/);
  assert.match(e.cbRaw({}, 'answer', `Q${q}`, '--comment', 'Shorter', '--draft').out, /--draft goes with --approve/);
  e.cb('answer', `Q${q}`, '--approve', '--draft');
  await e.tickUntil('the text', () => gh.view(7).title === 'Change feat/demo');
  ticks(e);
  assert.deepEqual(readies(gh), []);
  assert.match(e.cb('status'), /PR {6}PR #7 draft/);
  assert.doesNotMatch(e.cb('status'), /not approved yet/);
  const newer = s.askPrBody('## TL;DR\n\nA newer body.\n');
  e.cb('answer', `Q${newer.id}`, '--approve');
  await e.tickUntil('the newer text', () => gh.view(7).body === '## TL;DR\n\nA newer body.\n');
  ticks(e);
  assert.deepEqual(readies(gh), [], 'the developer kept it a draft');
  assert.match(e.cb('pr', 'ready', task), /Callboard marks PR #7 ready for review/);
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  ticks(e);
  assert.match(e.cb('pr', 'ready', task), /PR #7 is ready for review already; nothing changed/);
  const third = s.askPrBody('## TL;DR\n\nA third body.\n');
  const refused = e.cbRaw({}, 'answer', `Q${third.id}`, '--approve', '--draft');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /PR #7 is ready for review already.*gh pr ready --undo https:\/\/github\.com\/acme\/demo\/pull\/7/);
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = ?', third.id)[0]!.status, 'open');
  // Back to a draft on GitHub: only --ready marks it again.
  gh.set(7, { isDraft: true });
  ticks(e);
  e.cb('answer', `Q${third.id}`, '--approve', '--ready');
  await e.tickUntil('ready again', () => gh.view(7)['isDraft'] === false);
  assert.equal(readies(gh).length, 2);
});

for (const flags of [[], ['--draft']]) {
  test(`with no PR yet an approval ${flags.length ? 'with --draft opens it as a draft that carries the approved text' : 'opens it ready'}`, async (t) => {
    const e = setup(t);
    const { task, gh, s } = drafting(e, { off: true });
    s.converge();
    const q = await asked(e, s);
    e.cb('answer', `Q${q}`, '--approve', ...flags);
    await e.tickUntil('the PR', () => creates(gh).length === 1);
    ticks(e);
    assert.equal(/ --draft/.test(creates(gh)[0]!), flags.length === 1);
    assert.equal(gh.view(7).title, 'Change feat/demo');
    assert.deepEqual(readies(gh), []);
    assert.match(e.cb('status'), flags.length ? /PR {6}PR #7 draft/ : /PR {6}PR #7 open/);
    assert.doesNotMatch(e.cb('status'), /not approved yet/);
    if (flags.length) {
      e.cb('pr', 'ready', task);
      await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    } else {
      gh.set(7, { isDraft: true });
      ticks(e);
      assert.deepEqual(readies(gh), [], 'opened ready, its request is done');
    }
  });
}

onDraft('asked', "the choice waits with the advisor's check of an edited body and goes with the approval it sends", async ({ e, gh, q }) => {
  const body = join(e.dir, 'mine.md');
  writeFileSync(body, 'In my words.\n');
  e.cb('pref', 'set', 'advisor', 'on');
  assert.match(e.cb('answer', `Q${q}`, '--approve', '--draft', '--body', body), /\(K1\)/);
  e.cb('pref', 'set', 'advisor', 'off');
  write(e, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', '2026-12-01T09:00:00.000Z') ON CONFLICT DO NOTHING");
  write(e, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', '2026-12-01T09:00:00.000Z') ON CONFLICT DO NOTHING", e.home);
  write(e, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned') ON CONFLICT DO NOTHING", e.home);
  write(e, "UPDATE advisor_checks SET status = 'waiting', advisor = 'advisor-acme.advisor' WHERE id = 1");
  const sent = e.cbRaw({ CALLBOARD_PARTICIPANT: 'advisor-acme.advisor' }, 'advisor', 'checked', 'K1', '--none');
  assert.equal(sent.status, 0, sent.out);
  await e.tickUntil('the text', () => gh.view(7).body === 'In my words.\n');
  ticks(e);
  assert.deepEqual(readies(gh), []);
  assert.equal(gh.view(7)['isDraft'], true);
});

for (const how of ['ready', 'ready-before', 'refused'] as const) {
  onDraft('asked', `a ready ${how === 'ready' ? 'whose answer was lost is read back, not repeated' : `${how === 'refused' ? 'GitHub refused' : 'that never arrived'} waits for a retry`}`, async ({ e, task, gh, q }) => {
    if (how === 'refused') gh.failReady('GraphQL: no permission');
    else gh.lose(how);
    e.cb('answer', `Q${q}`, '--approve');
    await e.tickUntil('the attempt', () => readies(gh).length === 1);
    if (how === 'ready') {
      ticks(e, 4);
      assert.equal(gh.view(7)['isDraft'], false);
      assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
      assert.equal(readies(gh).length, 1);
      return;
    }
    await e.tickUntil('the failure', () => /\[publish\]/.test(e.cb('attention')));
    ticks(e);
    assert.equal(readies(gh).length, 1, how);
    assert.match(e.cb('attention'), /Callboard could not mark PR #7 ready for review: /);
    assert.match(e.cb('attention'), /run it by hand: gh pr ready https:\/\/github\.com\/acme\/demo\/pull\/7\n {5}or fix the cause\n {5}then callboard pr retry demo\.1/);
    gh.failReady(null);
    e.cb('pr', 'retry', task);
    await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    ticks(e);
    assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
  });
}

onDraft('asked', 'a request to mark it ready that is not done yet is kept by a newer approval', async ({ e, gh, s, q }) => {
  gh.failReady('GraphQL: no permission');
  e.cb('answer', `Q${q}`, '--approve');
  await e.tickUntil('the failure', () => /could not mark PR #7 ready/.test(e.cb('attention')));
  gh.failReady(null);
  const newer = s.askPrBody('## TL;DR\n\nA newer body.\n');
  e.cb('answer', `Q${newer.id}`, '--approve');
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  assert.equal(gh.view(7).body, '## TL;DR\n\nA newer body.\n');
});

for (const x of [
  { edit: { title: 'Their title' }, settle: 'keep', title: 'Their title', body: null },
  { edit: { body: 'Their body.\n' }, settle: 'keep', title: 'Change feat/demo', body: 'Their body.\n' },
  { edit: { title: 'Their title' }, settle: 'restore', title: 'Change feat/demo', body: null },
] as const) {
  onDraft('asked', `a ${'title' in x.edit ? 'title' : 'body'} edited after the last poll holds ready until pr ${x.settle}`, async ({ e, task, gh, q }) => {
    ticks(e);
    e.cb('config', 'set', 'pr-poll', '3600');
    ticks(e);
    e.cb('answer', `Q${q}`, '--approve');
    await e.tickUntil('the text', () => edits(gh).length === 1 && gh.view(7).title === 'Change feat/demo');
    const approved = gh.view(7).body;
    assert.deepEqual(readies(gh), [], 'the text goes in a pass of its own');
    gh.set(7, x.edit);
    await e.tickUntil('the item', () => /\[pr-body-edited\]/.test(e.cb('attention')));
    ticks(e);
    assert.deepEqual(readies(gh), []);
    const item = e.cb('attention');
    if ('title' in x.edit) assert.match(item, /- Change feat\/demo\n {5}\+ Their title/);
    else assert.match(item, /\+ Their body\./);
    assert.doesNotMatch(item, /\[publish\]/);
    e.cb('pr', x.settle, task);
    await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    assert.equal(gh.view(7).title, x.title);
    assert.equal(gh.view(7).body, x.body ?? approved);
    ticks(e);
    assert.doesNotMatch(e.cb('attention'), /\[pr-body-edited\]/);
  });
}

for (const how of ['keep', 'restore', 'poll'] as const) {
  onDraft('asked', `a first edit lost before GitHub took it, with the text changed by someone else meanwhile, keeps the hold and shows both until ${how === 'poll' ? 'a poll reads yours' : `pr ${how}`}`, async ({ e, task, gh, q, head }) => {
    gh.lose('edit-before');
    e.cb('answer', `Q${q}`, '--approve');
    // No pass waits for GitHub, so the edit is lost, and the text changed, before a pass reads the PR back.
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
    await e.tickUntil('the edit to start', () => rows(e, "SELECT 1 FROM github_calls WHERE step = 'body'").length === 1);
    await waitFor('the edit to be lost', () => edits(gh).length === 1, { env: e });
    gh.set(7, { title: 'Theirs', body: 'Theirs too.\n' });
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    await e.tickUntil('both texts', () => /\[pr-body-edited\]/.test(e.cb('attention')));
    ticks(e);
    assert.match(e.cb('attention'), /\+ Theirs too\./);
    assert.match(e.cb('attention'), /\+ Theirs\n/);
    assert.match(e.cb('status'), /PR #7 draft · title and body not approved yet/);
    assert.equal(waitOf(e, task, head), undefined);
    assert.deepEqual(readies(gh), []);
    if (how === 'poll') {
      // As after a restore whose answer was lost.
      gh.set(7, { title: 'Change feat/demo', body: '## TL;DR\n\nThe change on feat/demo.\n\n## Summary\n\nMore.\n' });
    } else e.cb('pr', how, task);
    await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
    assert.equal(gh.view(7).title, how === 'keep' ? 'Theirs' : 'Change feat/demo');
    ticks(e);
    assert.match(e.cb('status'), /PR {6}PR #7 open/);
    assert.doesNotMatch(e.cb('status'), /not approved yet/);
  });
}

onDraft('asked', 'an approval given while the draft is closed on GitHub says that nothing is published until it is reopened', async ({ e, gh, q }) => {
  gh.set(7, { state: 'CLOSED' });
  await e.tickUntil('the close', () => /\[pr-closed\]/.test(e.cb('attention')));
  assert.match(e.cb('answer', `Q${q}`, '--approve'), /PR #7 is closed on GitHub, so Callboard publishes nothing until it is reopened: gh pr reopen https:\/\/github\.com\/acme\/demo\/pull\/7/);
  ticks(e);
  assert.equal(creates(gh).length, 1);
  assert.deepEqual([...edits(gh), ...readies(gh)], []);
});

test('no delegate marks a PR ready', () => {
  assert.match(neverDelegated(['pr', 'ready', 'demo.1'])!, /ready/);
});

/** What the console's approval dialog shows of the question's PR. */
function dialogPr(e: Env, q: number): ReturnType<typeof questionPr> {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return questionPr(db, rows<QuestionRow>(e, 'SELECT * FROM questions WHERE id = ?', q)[0]!);
  } finally {
    db.close();
  }
}

onDraft('asked', 'the dialog names the draft, its checks, and the default; a draft the developer kept defaults to staying one, and a ready PR offers no choice', async ({ e, gh, s, q, head, task }, t) => {
  gh.real(t);
  gh.pr(7, { head, checks: 'passing', headRef: 'feat/demo' });
  gh.set(7, { isDraft: true });
  ticks(e);
  assert.deepEqual(dialogPr(e, q), { line: 'PR #7 is open as a draft with placeholder text (checks passing).', choice: { ready: true, opens: false } });
  e.cb('answer', `Q${q}`, '--approve', '--draft');
  await e.tickUntil('the text', () => gh.view(7).title === 'Change feat/demo');
  ticks(e);
  const newer = s.askPrBody('## TL;DR\n\nA newer body.\n').id;
  assert.deepEqual(dialogPr(e, newer), { line: 'PR #7 is a draft (checks passing).', choice: { ready: false, opens: false } });
  e.cb('pr', 'ready', task);
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
  ticks(e);
  assert.deepEqual(dialogPr(e, newer), { line: 'PR #7 is open for review (checks passing).', choice: null });
});

test('with no PR the dialog offers to open it ready or as a draft', async (t) => {
  const e = setup(t);
  const { s } = drafting(e, { off: true });
  s.converge();
  assert.deepEqual(dialogPr(e, await asked(e, s)), { line: 'No PR is open yet.', choice: { ready: true, opens: true } });
});

onDraft('asked', "a draft kept with an edited body stays the choice when you approve past the advisor's findings", async ({ e, gh, q }) => {
  const body = join(e.dir, 'mine.md');
  writeFileSync(body, 'In my words.\n');
  e.cb('pref', 'set', 'advisor', 'on');
  e.cb('answer', `Q${q}`, '--approve', '--draft', '--body', body);
  e.cb('pref', 'set', 'advisor', 'off');
  assert.equal(dialogPr(e, q)!.choice!.ready, false);
  e.cb('answer', `Q${q}`, '--approve', '--anyway', '--body', body);
  await e.tickUntil('the text', () => gh.view(7).body === 'In my words.\n');
  ticks(e);
  assert.deepEqual(readies(gh), []);
});

test('with a draft open', async (t) => {
  // Opened, polled, and asked about once: a dozen passes, which each test would otherwise repeat.
  const e = setup(t);
  const d = drafting(e);
  d.s.converge();
  await e.tickUntil('the draft', () => draftOpen(e));
  const head = e.git('rev-parse', 'feat/demo');
  const open = savedHome(t, e);
  const q = await asked(e, d.s);
  const states = { open, asked: savedHome(t, e) };
  for (const x of onDrafts) {
    await t.test(x.name, async (st) => {
      states[x.from]();
      await x.fn({ ...d, e, q, head }, st);
    });
  }
});
