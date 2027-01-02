// What Callboard publishes when GitHub does not answer as expected, with no
// session: the task converges seeded (seededConverged), with fake gh and a
// bare origin. The PR opens only on the converged commit as GitHub itself
// has it, so a branch GitHub cannot read, does not have, or has at another
// commit holds the open, as does a gh pr create that prints no PR URL; a gh
// pr edit that fails leaves the newly approved body for the developer to
// retry; a merged PR takes no new body; and a body approved before Callboard
// published is not opened by it. The failures a session must be running for
// are in e2e-publish.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { advance, basicInitiative, fakeGh, rows, seededConverged, setup, type Env, type FakeGh, type Seeded } from '../helpers.ts';

/** demo.1 converged with its PR-body question open, and fake gh. */
function pairTask(e: Env): { task: string; gh: FakeGh; s: Seeded } {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  return { task, gh, s };
}

const openQuestion = (e: Env) => rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0];
const publishItem = (e: Env) => /\[publish\][^\n]*\n {3}([^\n]*)/.exec(e.cb('attention'))?.[1] ?? '';
const creates = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr create')).length;

/** Asks the developer to retry, and waits for the next failure to open the PR to name this. */
async function retryUntil(e: Env, task: string, why: string, failure: RegExp): Promise<string> {
  assert.match(e.cb('pr', 'retry', task), /Callboard tries again on its next pass/);
  await e.tickUntil(why, () => failure.test(publishItem(e)));
  return publishItem(e);
}

test('the PR opens only on the converged commit as GitHub has it: a branch GitHub cannot read, does not have, or has elsewhere holds it, and so does a gh pr create that prints no PR URL', async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  // The push goes; then gh pr create fails, so the open is what each retry below tries.
  gh.failCreate('HTTP 502: Bad Gateway');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR refused', () => /could not open the PR/.test(publishItem(e)));
  gh.failCreate(null);

  // gh fails to read the branch, with something other than "not found".
  gh.failRef('HTTP 503: Service Unavailable');
  let item = await retryUntil(e, task, 'the read refused', /gh could not read/);
  assert.match(item, /^Callboard could not open the PR for feat\/demo with the body you approved in Q1: gh could not read feat\/demo on acme\/demo: .*HTTP 503: Service Unavailable/);
  gh.failRef(null);

  // GitHub has no such branch: the push went somewhere GitHub does not see.
  const elsewhere = join(e.dir, 'elsewhere.git');
  execFileSync('git', ['init', '-q', '--bare', elsewhere], { stdio: 'ignore' });
  gh.githubAt(elsewhere);
  item = await retryUntil(e, task, 'no branch reported', /has no branch/);
  assert.match(item, new RegExp(`acme/demo has no branch feat/demo, not the converged commit ${commit.slice(0, 10)}, so a PR would not show the reviewed commits\\. Check where origin pushes`));

  // GitHub's branch is at another commit.
  const main = e.git('rev-parse', 'main');
  execFileSync('git', ['push', '-q', elsewhere, `${main}:refs/heads/feat/demo`], { cwd: e.repo, stdio: 'ignore' });
  item = await retryUntil(e, task, 'the other head reported', /is at/);
  assert.match(item, new RegExp(`feat/demo on acme/demo is at ${main.slice(0, 10)}, not the converged commit ${commit.slice(0, 10)}`));
  assert.equal(creates(gh), 1, 'gh pr create ran only the first time, never on a branch that was not the converged commit');
  gh.githubAt(null);

  // gh pr create succeeds but prints no PR URL: nothing is recorded as the PR.
  gh.createPrints('Warning: 1 uncommitted change\n');
  item = await retryUntil(e, task, 'no URL reported', /printed no PR URL/);
  assert.match(item, /gh pr create printed no PR URL: Warning: 1 uncommitted change\./);
  assert.match(e.cb('attention'), /→ run it by hand: gh pr create --repo acme\/demo --base main --head feat\/demo .*\n {5}then record it: callboard pr --task demo\.1 --url <the URL gh printed>/);
  assert.equal(rows(e, 'SELECT 1 FROM prs').length, 0);

  gh.createPrints(null);
  e.cb('pr', 'retry', task);
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  assert.equal(publishItem(e), '');
  assert.deepEqual(rows<{ status: string }>(e, "SELECT status FROM publishes WHERE step = 'open' ORDER BY id").map((r) => r.status), ['failed', 'failed', 'failed', 'failed', 'failed', 'done']);
});

test('a push to a path on this machine that GitHub cannot be asked about waits for GitHub, as any outage does, and asks nobody', async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  gh.failRef('Post "https://api.github.com/graphql": unexpected EOF');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  const failed = () => rows<{ error: string }>(e, "SELECT error FROM publishes WHERE step = 'push' AND status = 'failed'");
  let passes = '';
  for (let i = 0; i < 20 && !failed().length; i++) passes += e.cb('tick');
  assert.equal(failed().length, 1, passes);
  assert.equal(publishItem(e), '', 'nothing for the developer to do');
  assert.match(e.cb('attention'), /\[github\][^]*unexpected EOF/);
  // Whether GitHub has the commit is not known, and nothing says that it lacks it.
  const error = failed()[0]!.error;
  for (const text of [error, e.cb('attention'), e.cb('log', task), passes]) assert.doesNotMatch(text, /does not have the converged commit|did not push|branch is not it|not pushed: GitHub's/);
  assert.match(error, /whether feat\/demo on acme\/demo has it could not be checked: .*unexpected EOF/);
  assert.match(e.cb('log', task), /could not check whether feat\/demo on acme\/demo has [0-9a-f]{10}/);
  assert.match(passes, /push not checked: gh could not read feat\/demo on acme\/demo/);
  gh.failRef(null);
  advance(e, 65_000);
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  assert.doesNotMatch(e.cb('attention'), /\[(github|publish)\]/);
});

test('a failing gh pr edit leaves the newly approved body for the developer, with the command; it goes on retry; a merged PR takes no new body', async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened and polled', () => rows(e, 'SELECT 1 FROM prs WHERE body IS NOT NULL').length === 1);

  // The author asks for a different body; GitHub refuses the edit.
  const author = rows<{ agent_name: string }>(e, 'SELECT agent_name FROM participants WHERE id = ?', `${task}.author`)[0]!.agent_name;
  const ask = (name: string, text: string) => {
    const file = join(s.worktree, '..', 'pr-bodies', name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
    const r = e.cbAt(s.worktree, 'ask', '--task', task, '--kind', 'pr-body', '--title', 'Do the demo', '--file', file, 'PR body for feat/demo, again', '--as', author);
    assert.equal(r.status, 0, r.out);
    e.cb('tick');
    return openQuestion(e)!.id;
  };
  const q2 = ask('next.md', '## TL;DR\n\nA better body.\n');
  gh.failEdit('GraphQL: Resource not accessible by integration (updatePullRequest)');
  e.cb('answer', `Q${q2}`, '--approve');
  await e.tickUntil('the edit refused', () => /could not set the body/.test(publishItem(e)));
  const att = e.cb('attention');
  assert.match(att, new RegExp(`Callboard could not set the body you approved in Q${q2} on the PR: GraphQL: Resource not accessible by integration \\(updatePullRequest\\)\\. It tries again only when you ask; nothing was forced\\.`));
  assert.match(att, new RegExp(`→ run it by hand: gh pr edit https://github\\.com/acme/demo/pull/7 --title 'Do the demo' --body-file \\S+Q${q2}/v1-agent\\.md\\n {5}or fix the cause\\n {5}then callboard pr retry demo\\.1`));
  assert.match(e.cb('log', task), new RegExp(`could not set the body you approved in Q${q2} on PR #7: GraphQL`));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('pr edit')).length, 1, 'not tried again on its own');
  assert.equal(gh.view(7).body, rows<{ text: string }>(e, 'SELECT text FROM documents WHERE question_id = 1')[0]!.text, 'the PR keeps the body it had');

  gh.failEdit(null);
  e.cb('pr', 'retry', task);
  await e.tickUntil('the new body on the PR', () => gh.view(7).body === '## TL;DR\n\nA better body.\n');
  assert.equal(gh.view(7).title, 'Do the demo');
  e.cb('tick');
  assert.equal(publishItem(e), '');

  // Once the PR merged, a body approved after it is not set.
  gh.pr(7, { state: 'MERGED', head: '@feat/demo' });
  await e.tickUntil('the merge seen', () => rows(e, "SELECT 1 FROM prs WHERE state = 'MERGED'").length === 1);
  const q3 = ask('late.md', '## TL;DR\n\nToo late.\n');
  e.cb('answer', `Q${q3}`, '--approve');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('pr edit')).length, 2, 'no edit of a merged PR');
  assert.equal(publishItem(e), '');
});

test('a body approved before Callboard published is pushed but not opened by it: its author opened PRs then', async (t) => {
  const e = setup(t);
  const { gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  // Callboard began publishing after this approval (the setting a database gets when it first publishes).
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("UPDATE settings SET value = '9999-01-01T00:00:00.000Z' WHERE key = 'publishes_since'").run();
  db.close();
  const commit = e.git('rev-parse', 'feat/demo');
  await e.tickUntil('the push', () => rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done'").length === 1);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(execFileSync('git', ['rev-parse', 'refs/heads/feat/demo'], { cwd: gh.remote, encoding: 'utf8' }).trim(), commit);
  assert.equal(creates(gh), 0, 'no PR opened');
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE step = 'open'").length, 0);
  assert.equal(publishItem(e), '');
});
