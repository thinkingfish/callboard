// An author whose repository keeps no engineering journal reads nothing
// about one, from the briefing to the open PR; an author whose repository
// keeps one is told the journal step. The fact is docs/journal at the
// task's base, read outside src/core and passed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, setup, tempDir } from './helpers.ts';
import { renderPrefs, resolvePrefs } from '../src/core/prefs.ts';
import { docsSection } from '../src/core/docs.ts';
import { briefing, convergedPrompt, firstReviewPrompt, prBodyAnswerPrompt, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';
import { branchEntries, journalState, keepsJournal } from '../src/followup.ts';
import { prefsSection, taskCtx } from '../src/engine.ts';
import { openDb } from '../src/db.ts';
import { q } from '../src/store.ts';
import { execFileSync } from '../src/spawn.ts';

const JOURNAL = /journal/i;
// The developer has a journal skill preference everywhere; a repository without a journal still must not hear of it.
const prefs = resolvePrefs([{ layer: 'global', scope: '', key: 'skills.journal', value: 'engineering-journal' }]);
const ctx = (journal: boolean): TaskCtx => ({ taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs, journal });
const part = (role: PartCtx['role']): PartCtx => ({ role, agentName: `claude-${role}`, worktree: '/w', context: [] });

/** Every text an author (or its reviewer) receives from launch to an open PR, in order. */
function texts(t: TaskCtx): Record<string, string> {
  const converged = (stage: 'pr-body' | 'private', journal?: 'closed' | 'no-entry' | 'none') =>
    convergedPrompt(t, { id: 1, round: 2, commit: 'c0ffee', reviewer: 'r', stage, journal, bodyFile: '/w/pr.md', places: ['a.md:1'] });
  return {
    author: briefing(t, part('author')),
    reviewer: briefing(t, part('reviewer')),
    worker: briefing(t, part('worker')),
    review: firstReviewPrompt(t, part('reviewer'), { id: 4, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '' }),
    'plan review': firstReviewPrompt(t, part('reviewer'), { id: 5, revision: 'c0ffee', commit: 'c0ffee', inputs: [], note: '', plan: true }),
    prefs: renderPrefs(t.prefs, t),
    'pr-body': converged('pr-body', t.journal ? 'no-entry' : 'none'),
    private: converged('private'),
    answer: prBodyAnswerPrompt(t, { id: 2, qid: 1, question: 'PR body ready', answer: 'open it', body: '/h/v1.md', approved: true }),
    comment: prBodyAnswerPrompt(t, { id: 3, qid: 1, question: 'PR body ready', answer: 'shorter', body: '/h/v1.md' }),
  };
}

test('a repository without a journal: no briefing, preference, or prompt on the way to an open PR mentions one', () => {
  for (const [name, text] of Object.entries(texts(ctx(false)))) assert.doesNotMatch(text, JOURNAL, name);
  assert.match(texts(ctx(false))['pr-body']!, /No PR is open yet\.\n/);
});

test('a repository with a journal: the briefing names the journal step, the preference reaches the session, and the PR number goes in the entry', () => {
  const x = texts(ctx(true));
  assert.match(x['author']!, /drafting the PR body and asking the developer to approve it, then closing the journal entry with the PR number once the PR is open\./);
  assert.match(x['author']!, /Finish the journal entry's text, with its results and the branch that merges it, before you submit the revision you expect to converge, and leave its status: open and its prs: as they are/);
  assert.match(x['review']!, /A journal entry whose text is not finished, such as its results or the branch that merges it, is a finding: once the review converges, only its status, updated, and prs change\./);
  assert.doesNotMatch(x['plan review']!, /whose text is not finished/, "a plan's results are still to come");
  assert.match(x['prefs']!, /For engineering journal entries, use the engineering-journal skill\./);
  assert.match(x['pr-body']!, /No PR is open yet, and this branch changes no journal entry\./);
  assert.match(x['answer']!, /Once the PR is open, Callboard tells you to close the journal entry with its number\./);
  assert.doesNotMatch(x['answer']!, /docs-only commit/, 'no catch-up commit for the PR number');
});

test("keepsJournal reads docs/journal committed at the base or on the task's branch, not the working tree or another branch", (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init');
  mkdirSync(join(repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  assert.equal(keepsJournal(repo, 'main', 'main'), false, 'uncommitted');
  git('checkout', '-q', '-b', 'feat');
  git('add', '.');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'commit', '-qm', 'journal');
  git('branch', 'other', 'main');
  assert.equal(keepsJournal(repo, 'main', 'other'), false, 'only on another branch');
  assert.equal(keepsJournal(repo, 'main', 'feat'), true, 'the task branch adopts one');
  assert.equal(keepsJournal(repo, 'feat', 'other'), true, 'the base keeps one');
  assert.equal(keepsJournal(repo, 'no-such-base', 'no-such-branch'), false);
});

test('an entry whose name git quotes is read like any other: one still open keeps the journal open', (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...a], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-q', '-b', 'feat');
  mkdirSync(join(repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'journal', 'a.md'), '---\nstatus: shipped\nprs: [7]\n---\n# A\n');
  writeFileSync(join(repo, 'docs', 'journal', 'é.md'), '---\nstatus: open\nprs: []\n---\n# E\n');
  git('add', '.');
  git('commit', '-qm', 'Two entries');
  assert.deepEqual(journalState(repo, 'main', 'feat', 7), { kind: 'open', entries: ['docs/journal/é.md'] });
  assert.deepEqual(branchEntries(repo, 'main', 'feat'), ['a.md', 'é.md']);
});

test("a task's context, preference section, and docs skills follow whether its repository keeps a journal", (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'docs/guide', '--title', 'Guide', '--template', 'docs', '--track', `${e.repo}:spec.md`, '--reader', 'a new user');
  e.cb('pref', 'set', 'skills.journal', 'engineering-journal');
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  const read = () => {
    const pair = q.task(db, task)!;
    const docs = q.task(db, 'demo.2')!;
    const d = taskCtx(db, docs);
    return { tctx: taskCtx(db, pair), section: prefsSection(db, pair), docs: docsSection(d.docs!, 'author') };
  };

  const without = read();
  assert.equal(without.tctx.journal, false);
  assert.doesNotMatch(briefing(without.tctx, part('author')), JOURNAL);
  assert.doesNotMatch(without.section, JOURNAL);
  assert.doesNotMatch(without.docs, JOURNAL);

  // The pair task's branch adopts a journal: its convergence closes the entry (journalState reads the
  // branch), so the prompts after it, through recording the PR number, name the journal too.
  e.git('checkout', '-q', '-b', 'feat/demo');
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', '2026-11-30-demo.md'), '---\nstatus: shipped\n---\n# Demo\n');
  e.git('add', 'docs');
  e.git('commit', '-qm', 'Open a journal');
  e.git('checkout', '-q', 'main');
  assert.deepEqual(journalState(e.repo, 'main', 'feat/demo'), { kind: 'closed' });
  const adopted = read();
  assert.equal(adopted.tctx.journal, true);
  assert.match(prBodyAnswerPrompt(adopted.tctx, { id: 2, qid: 1, question: 'q', answer: 'open it', body: '/h/v1.md', approved: true }), /close the journal entry with its number/);
  assert.doesNotMatch(adopted.docs, JOURNAL, "the docs task's branch did not adopt one");

  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', 'docs');
  e.git('commit', '-qm', 'Keep a journal');
  const kept = read();
  assert.equal(kept.tctx.journal, true);
  assert.match(briefing(kept.tctx, part('author')), /closing the journal entry/);
  assert.match(kept.section, /For engineering journal entries, use the engineering-journal skill\./);
  assert.match(kept.docs, /engineering-journal/);
});
