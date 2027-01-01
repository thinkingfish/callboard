// Docs tasks end to end, with the fake harness: a docs task that tracks
// another repository converges on a comment-only change, with skills
// observed and declared; a code change fails the behavior-change check until the
// developer accepts it; a missing always skill holds the editor's
// convergence until the developer decides; and a change to a tracked
// worktree is flagged; and a docs task is published as any pair task is:
// Callboard pushes it and opens its PR on the developer's approval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentDid, fakeGh, rows, setup, waitFor, type Env } from './helpers.ts';

const READER = 'a new user who wants to run a first review exchange';

/** A repository the docs task tracks: it reads it and must never change it. */
function trackedRepo(e: Env): { path: string; head: string } {
  const path = join(e.dir, 'lib');
  mkdirSync(path);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(path, 'lib.ts'), 'export function answer(): number {\n  return 42;\n}\n');
  git('add', '.');
  git('commit', '-qm', 'lib');
  return { path, head: git('rev-parse', 'HEAD') };
}

function docsWorld(e: Env, scripts: { author: unknown[]; reviewer: unknown[] }, readers: string[]): { task: string; lib: { path: string; head: string } } {
  // The target is a code repository: it has a source file on main.
  mkdirSync(join(e.repo, 'src'));
  writeFileSync(join(e.repo, 'src', 'app.ts'), 'export const answer = 42; // the answer\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'app');
  const lib = trackedRepo(e);
  const prof = e.profile('acme', scripts);
  e.cb('workspace', 'set', 'acme', '--fake', prof);
  e.cb('initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Docs', '--repo', e.repo);
  const out = e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'docs/guide', '--title', 'Guide', '--brief', 'Explain the answer.',
    '--template', 'docs', '--track', `${lib.path}:lib.ts`, ...readers.flatMap((r) => ['--reader', r]));
  assert.match(out, /demo\.1 tracks .*lib at its default branch \(lib\.ts\), read-only; pinned when you plan it/);
  // The template's harnesses are Codex and Claude; the test runs the fake harness in both roles.
  const plan = e.cb('plan', 'demo.1', '--author-harness', 'fake', '--reviewer-harness', 'fake');
  assert.match(plan, /EDITOR \(reviewer\)  demo\.1\.reviewer/);
  assert.match(plan, new RegExp(`tracked          lib@${lib.head.slice(0, 7)} read-only at .*track-demo-1-reviewer; paths lib\\.ts`));
  e.cb('delivery', 'on', 'demo');
  return { task: 'demo.1', lib };
}

/** Every prompt the fake harness recorded under the profile, joined. */
function transcripts(e: Env): string {
  const root = join(e.dir, 'profile-acme', 'projects');
  return readdirSync(root).flatMap((d) => readdirSync(join(root, d)).map((f) => readFileSync(join(root, d, f), 'utf8'))).join('\n');
}

test('a docs task tracking another repository converges on a comment-only change, with skills observed and declared', async (t) => {
  const e = setup(t);
  const { task, lib } = docsWorld(e, {
    author: [{ match: 'You are the author', do: [
      { skill: 'technical-prose' },
      { skillTool: 'sweep-comments' },
      { commit: { file: 'src/app.ts', text: '// The answer the guide explains.\nexport const answer = 42; // the answer, unchanged\n', message: 'Explain the answer in a comment' } },
      { commit: { file: 'GUIDE.md', text: '# Guide\n\nThe answer is 42 (lib@pinned:lib.ts:2).\n', message: 'Add the guide' } },
      { submit: { inputs: [], note: 'first draft' } },
    ] }],
    reviewer: [{ match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Read cold as a new user, against the source.\nSkills invoked: technical-prose' } }] }],
  }, []);

  // A docs task names its readers before it starts.
  const blocked = e.cb('start', task);
  assert.match(blocked, /blocked: demo\.1 is a docs task and names no readers\. .*callboard docs readers demo\.1 --reader/);
  assert.match(e.cb('docs', 'readers', task, '--reader', READER), /demo\.1 is written for 1 reader:\n {2}- a new user/);
  assert.match(e.cb('start', task), /started/);

  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = ? AND next = 'converged'", task).length > 0);
  // A docs task's author gets the convergence prompt too: it asks for the PR body, with what the docs were checked against.
  await e.tickUntil('the pr-body prompt sent', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body' AND status = 'sent'", task).length > 0);

  // Each session read its own detached worktree of the tracked repository, at the pinned commit.
  const wts = rows<{ path: string; rev: string }>(e, 'SELECT path, rev FROM tracked_worktrees ORDER BY path');
  assert.equal(wts.length, 2);
  for (const w of wts) {
    assert.equal(w.rev, lib.head);
    assert.equal(execFileSync('git', ['-C', w.path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), lib.head);
    assert.throws(() => execFileSync('git', ['-C', w.path, 'symbolic-ref', '-q', 'HEAD'], { stdio: 'ignore' }), 'detached');
  }
  // The briefings, which a docs task's charter makes long enough to go by file, carried the charter, the readers, the
  // tracked worktree, and each role's skills.
  const briefings = join(e.home, 'briefings');
  const said = transcripts(e) + readdirSync(briefings).map((f) => JSON.stringify(readFileSync(join(briefings, f), 'utf8'))).join('\n');
  assert.match(said, /Scope\. Nothing here changes what software does\./);
  assert.match(said, /Skills for you, the editor:\\n- technical-prose \(prose\): always/);
  assert.match(said, /Skills for you, the author:\\n- technical-prose \(prose\): always\\n- sweep-comments \(code comments\): always, for a round that changes code comments/);
  assert.match(said, new RegExp(`- lib@${lib.head.slice(0, 7)} \\(${lib.head}\\) at [^;]*track-demo-1-author; the docs describe lib\\.ts`));
  assert.match(said, new RegExp(`- ${READER}`));
  assert.match(said, new RegExp(`The PR body of this docs task states what the docs were checked against, in one line: Checked against lib@${lib.head.slice(0, 7)}\\.`));

  const status = e.cb('status');
  assert.match(status, /Stage {3}review converged at round 1/);
  assert.match(status, new RegExp(`Checked against lib@${lib.head.slice(0, 7)}`));
  assert.match(status, /Skills {2}submission S1 by fake-author \(author\): observed: technical-prose, sweep-comments; declared: none/);
  assert.match(status, /Skills {2}round 1 by fake-reviewer \(editor\): observed: none; declared: technical-prose/);
  assert.match(status, /\n {4}editor {3}fake-reviewer/);
  assert.match(status, /Read {4}did it help the readers it names\? callboard docs helped demo\.1/);
  const att = e.cb('attention');
  assert.doesNotMatch(att, /\[behavior-change\]|\[skills\]|\[docs-scope\]/);
  // Whether the docs helped is the developer's to record, when they like: the item asks for the ack alone.
  assert.match(att, new RegExp(`\\[converged\\][^]*Checked against lib@${lib.head.slice(0, 7)}\\. Whether it helped its reader \\(${READER}\\) is yours to record, if you like, here or from the day's digest: callboard docs helped demo\\.1 yes\\|partly\\|no\\.`));
  assert.match(att, /→ callboard ack demo\.1/);
  assert.doesNotMatch(att, /record your read/);
  assert.match(e.cb('docs', 'helped', task, 'partly', '--note', 'the trial needed a sandbox'), /helped their readers: partly/);
  assert.match(e.cb('status'), /Read {4}you said it helped: partly \(the trial needed a sandbox\)/);
  assert.match(e.cb('docs', 'show', task), /behavior-change [0-9a-f]{7}: passed/);
  // Nothing failed, so nothing can be rejected; reject is behavior-change's verb, and return its old one.
  assert.match(e.cbRaw({}, 'verdict', task, 'behavior-change', 'reject').out, /^callboard: demo\.1 has no behavior changes listed in attention; nothing to send back\n$/);
  assert.match(e.cbRaw({}, 'verdict', task, 'behavior-change', 'return').out, /^callboard: usage: verdict <task> behavior-change accept\|reject \[--note TEXT\]\n$/);
  // text-only return, the old name, still runs as behavior-change reject, and names the new form.
  const old = e.cbRaw({}, 'verdict', task, 'text-only', 'return');
  assert.equal(old.status, 2);
  assert.match(old.out, /^text-only is now behavior-change; next time run: callboard verdict demo\.1 behavior-change reject\ncallboard: demo\.1 has no behavior changes listed in attention; nothing to send back\n$/);

  // Close removes the tracked worktrees Callboard created, since they are
  // unchanged, once the author has ended its turn on the pr-body prompt:
  // close types /exit only into a session at rest.
  const authorProfile = rows<{ profile: string }>(e, 'SELECT profile FROM participants WHERE id = ?', `${task}.author`)[0]!.profile;
  await waitFor('the author to end its turn on the pr-body prompt', () => agentDid(authorProfile, 'turn-end', { role: 'author' }) >= 2, { env: e });
  const closed = e.cb('close', task);
  for (const w of wts) {
    assert.match(closed, new RegExp(`tracked worktree ${w.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: removed \\(clean, at the pinned`));
    assert.ok(!existsSync(w.path));
  }
});

test("a docs task is published as any pair task: on the developer's approval Callboard pushes its branch and opens the PR; neither its writer nor its editor pushes", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const { task } = docsWorld(e, {
    author: [
      { match: 'You are the author', do: [
        { skill: 'technical-prose' },
        { commit: { file: 'GUIDE.md', text: '# Guide\n\nThe answer is 42.\n', message: 'Add the guide' } },
        { submit: { inputs: [], note: 'first draft' } },
      ] },
      { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
      { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
    ],
    reviewer: [{ match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Read cold as a new user.\nSkills invoked: technical-prose' } }] }],
  }, [READER]);
  e.cb('config', 'set', 'pr-poll', '0');
  assert.match(e.cb('start', task), /started/);
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'open'", task).length > 0);
  const commit = e.git('rev-parse', 'docs/guide');
  assert.equal(execFileSync('git', ['for-each-ref', 'refs/heads'], { cwd: gh.remote, encoding: 'utf8' }), '', 'nothing pushed before the approval');
  const qid = rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body'", task)[0]!.id;
  e.cb('answer', `Q${qid}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', task).length === 1);
  assert.equal(execFileSync('git', ['rev-parse', 'refs/heads/docs/guide'], { cwd: gh.remote, encoding: 'utf8' }).trim(), commit, 'Callboard pushed the converged commit');
  const approved = rows<{ text: string }>(e, 'SELECT text FROM documents WHERE question_id = ?', qid)[0]!.text;
  assert.equal(gh.view(7).body, approved, 'the PR carries the approved body');
  assert.ok(gh.calls().some((c) => c.startsWith('pr create --repo acme/demo --base main --head docs/guide')), gh.calls().join('\n'));
});

test('a code change, a missing skill, and a changed tracked worktree are flagged, and hold the editor until the developer decides', async (t) => {
  const e = setup(t);
  const converge = (body: string) => [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: `${body}\nSkills invoked: technical-prose` } }];
  const { task } = docsWorld(e, {
    author: [
      { match: 'You are the author', do: [
        { touchTracked: { file: 'NOTES.md', text: 'scratch notes\n' } },
        { commit: { file: 'src/app.ts', text: 'export const answer = 43; // the answer\n', message: 'Change the answer' } },
        { submit: { inputs: [], note: 'first draft' } },
      ] },
      { match: 'miss a skill', do: [
        { skill: 'technical-prose' },
        { commit: { file: 'GUIDE.md', text: '# Guide\n', message: 'Add the guide' } },
        { submit: { inputs: [] } },
      ] },
    ],
    reviewer: [
      { match: 'Review request', do: converge('Read cold.') },
      { match: 'answered in round|submitted a revision of', do: converge('Read again.') },
    ],
  }, [READER]);
  e.cb('start', task);

  await e.tickUntil('the docs-check hold on convergence', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = ? AND next = 'waiting-on-yao' AND reason LIKE '%converged, but%'", task).length > 0);
  const att = e.cb('attention');
  assert.match(att, /\[docs-scope\] Docs · demo\.1[^]*S1 of demo\.1: a session changed a tracked repository[^]*lib worktree of the author at .*track-demo-1-author: 1 changed or untracked path: NOTES\.md/);
  assert.match(att, /\[behavior-change\] Docs · demo\.1[^]*demo\.1 changes behavior \(code or configuration\) in commit [0-9a-f]{7}, which a docs task normally doesn't, so the editor cannot converge past it:\n {3}src\/app\.ts: changes code, not only comments\n {5}@@ -1 \+1 @@\n {5}-export const answer = 42; \/\/ the answer\n {5}\+export const answer = 43; \/\/ the answer/);
  assert.match(att, /→ accept it here with callboard verdict demo\.1 behavior-change accept\n {5}or reject it to have the author revert it: callboard verdict demo\.1 behavior-change reject \[--note TEXT\]/);
  assert.match(att, /\[skills\] Docs · demo\.1[^]*submission S1 by fake-author \(author\) misses technical-prose \(observed: none; declared: none\)\. A round without an always skill holds the editor's convergence\./);
  assert.doesNotMatch(att, /\[hold-docs-check\]/);
  assert.match(e.cb('status'), /Next {4}nobody, waiting on the developer \(docs-check\): reviewer round 1 converged, but commit [0-9a-f]{7} changes behavior \(code or configuration\); submission S1 by fake-author \(author\) misses technical-prose/);

  // Accepting the code change leaves the missing skill holding.
  assert.match(e.cb('verdict', task, 'behavior-change', 'accept'), /accepted the behavior changes in commit [0-9a-f]{7}; recorded/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[behavior-change\]/);
  assert.match(e.cb('status'), /waiting on the developer \(docs-check\): reviewer round 1 converged, but submission S1 by fake-author \(author\) misses technical-prose/);

  // Sent back: the author invokes the skill and submits again; the editor converges, and the accepted change stays accepted.
  assert.match(e.cb('verdict', task, 'skills', 'return', '--note', 'use technical-prose on the guide'), /sent the missing skills in S1 back to the role that wrote each/);
  await e.tickUntil('the docs-return prompt sent', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'docs-return' AND status = 'sent'", task).length > 0);
  const ret = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'docs-return'")[0]!.prompt;
  assert.match(ret, /The developer sent back rounds of yours on docs\/guide that miss a skill[^]*misses technical-prose[^]*The developer's note: use technical-prose on the guide/);
  await e.tickUntil('convergence at round 2', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = ? AND next = 'converged' AND rounds = 2", task).length > 0);
  const status = e.cb('status');
  assert.match(status, /Stage {3}review converged at round 2/);
  assert.match(status, /Skills {2}submission S2 by fake-author \(author\): observed: technical-prose/);
  assert.match(e.cb('docs', 'show', task), /behavior-change [0-9a-f]{7}: FAILED; you accepted it at/);
});
