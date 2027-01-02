// After convergence: Callboard tells the author each next step through to an
// open PR (the PR body and the developer's approval; once the PR is open, the
// journal entry closed with its number), pushes each converged commit and
// opens the PR itself, once per converged round, and holds every push while
// a private name is in a public repository. The answer to the author's
// question goes before a prompt that waited on it. Fake harness and a fake gh.
// private-check in a read-only home starts no session: it is in
// test/cli-followup.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { agentDid, agentEvents, basicInitiative, fakeGh, openGate, rows, seededConverged, seededPair, setup, waitFor, type Env } from './helpers.ts';

const FOLLOW_UPS = "('journal', 'pr-body', 'push', 'private', 'rebase', 'checks', 'pr-merged')";

function followUps(e: Env, task: string): { kind: string; trigger_key: string; status: string; prompt: string }[] {
  return rows(e, `SELECT kind, trigger_key, status, prompt FROM handoffs WHERE task_id = ? AND kind IN ${FOLLOW_UPS} ORDER BY id`, task);
}

const sent = (e: Env, task: string, kind: string) => followUps(e, task).filter((h) => h.kind === kind && h.status === 'sent').length;

/** What the bare origin holds for a branch, or null. */
const onOrigin = (remote: string, branch: string) => {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: remote, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

test('a converged task goes to an open PR that Callboard pushes and opens on the developer\'s one approval; the journal entry closes with its number, and nobody types into the author', async (t) => {
  const e = setup(t);
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'journal');
  const gh = fakeGh(e);
  const entry = 'docs/journal/2026-11-29-demo.md';
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author', do: [
        { commit: { file: 'draft.md', text: 'draft v1\n', message: 'Draft' } },
        { commit: { file: entry, text: '---\nstatus: open\nprs: []\n---\n# Demo\n', message: 'Open the journal entry' } },
        { submit: { inputs: ['spec.md'] } },
      ] },
      { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
      { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
      { match: 'close the engineering journal entry with the PR', do: [
        { commit: { file: entry, text: '---\nstatus: shipped\nprs: [7]\n---\n# Demo\n', message: 'Close the journal entry' } },
        { submit: { inputs: [] } },
      ] },
    ],
    reviewer: [
      { match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  // Convergence with the journal entry open: the PR body comes first, and the entry stays open until the PR has a number.
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length === 1);
  const body = followUps(e, task).find((h) => h.kind === 'pr-body')!;
  assert.match(body.prompt, /^\[callboard handoff H\d+\]\nYour review converged: fake-reviewer signed round 1 on feat\/demo/);
  assert.match(body.prompt, /No PR is open yet\.\n/);
  assert.match(body.prompt, /Draft the PR body with the pr-guide skill, and write it to .*\/pr-bodies\/feat-demo\.md/);
  assert.match(body.prompt, /callboard ask --task demo\.1 --kind pr-body --title "<the PR title>" --file \S+pr-bodies\/feat-demo\.md "/);
  assert.match(body.prompt, /Leave the journal entry open: once the PR is open, Callboard tells you to set its status, updated, and prs, and nothing else\./);
  assert.equal(sent(e, task, 'journal'), 0, 'no journal step before the PR');
  const [qn] = rows<{ id: number; text: string; kind: string; title: string; commit_sha: string }>(e, "SELECT id, text, kind, title, commit_sha FROM questions WHERE status = 'open'");
  assert.equal(qn!.kind, 'pr-body');
  assert.equal(qn!.title, 'Change feat/demo');
  assert.equal(qn!.commit_sha, e.git('rev-parse', 'feat/demo'));
  assert.match(qn!.text, /^PR body for feat\/demo is ready for your approval\. Approving it lets Callboard push feat\/demo, open the PR with this title and body exactly/);
  const [copy] = rows<{ path: string; text: string }>(e, 'SELECT path, text FROM documents WHERE question_id = ?', qn!.id);
  assert.match(e.cb('attention'), /\[decision\] Initiative demo · demo\.1[\s\S]*the PR's title: "Change feat\/demo"\./);
  assert.equal(onOrigin(gh.remote, 'feat/demo'), null, 'nothing pushed before the approval');
  const converged = e.git('rev-parse', 'feat/demo');

  // The developer's one answer: Callboard pushes the converged commit and opens the PR with the approved title and body, byte for byte.
  e.cb('answer', `Q${qn!.id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', task).length === 1);
  assert.equal(onOrigin(gh.remote, 'feat/demo'), converged);
  const create = gh.calls().find((c) => c.startsWith('pr create'))!;
  assert.equal(create, `pr create --repo acme/demo --base main --head feat/demo --title Change feat/demo --body-file ${copy!.path}`);
  assert.equal(gh.view(7).body, copy!.text);
  const [pr] = rows<{ number: number; recorded_by: string; body_question: number }>(e, 'SELECT number, recorded_by, body_question FROM prs WHERE task_id = ?', task);
  assert.deepEqual({ ...pr }, { number: 7, recorded_by: 'callboard', body_question: qn!.id });
  const answer = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer'")[0]!.prompt;
  assert.match(answer, /The developer answered your PR-body question Q1 on task demo\.1\.\n\nQuestion: PR body for feat\/demo/);
  assert.match(answer, /The developer approved it\. Callboard pushed feat\/demo and opened PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) with the approved title and body exactly; you do nothing for it\./);
  assert.doesNotMatch(answer, /git push|gh pr create|callboard pr --task/);

  // With the PR open, the entry is closed with its number; Callboard checks that commit itself and pushes it, with no reviewer turn.
  await e.tickUntil('the journal commit pushed', () => sent(e, task, 'journal') === 1 && onOrigin(gh.remote, 'feat/demo') !== converged
    && onOrigin(gh.remote, 'feat/demo') === e.git('rev-parse', 'feat/demo'));
  const journal = followUps(e, task).find((h) => h.kind === 'journal')!;
  assert.match(journal.prompt, /PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) is open: Callboard pushed the reviewed commits to it\./);
  assert.match(journal.prompt, new RegExp(`1\\. In the frontmatter of ${entry}, set status to shipped .*prs: \\[7\\] when it was empty`));
  assert.match(e.git('show', `feat/demo:${entry}`), /prs: \[7\]/);

  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind IN ('first-review', 're-review', 'catch-up')").length, 1, 'the close is not reviewed');
  assert.equal(rows(e, 'SELECT 1 FROM rounds').length, 1);
  // Approved, it leads with its place in the merge line; the close is on GitHub, so it is not said to be still to push.
  assert.match(e.cb('status'), /Stage   merging next(?! · its latest commit is to be pushed)[^;\n]*; review converged at round 1 \(commit \w{10}\); the journal close \w{10} was checked by Callboard, not by a reviewer/);

  // Every follow-up went once, through the handoff path: no typed hold, nothing to release, no push prompt.
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(followUps(e, task).map((h) => `${h.kind}:${h.status}`), ['pr-body:sent', 'journal:sent']);
  assert.equal(rows(e, 'SELECT 1 FROM participants WHERE typed_at IS NOT NULL').length, 0);
  assert.equal(rows(e, 'SELECT 1 FROM questions').length, 1, 'the developer answered one question');
  // The approval asked for a PR ready for review, and it opened as one: that request is settled with no second call.
  assert.deepEqual(rows<{ step: string; status: string }>(e, 'SELECT step, status FROM publishes ORDER BY id').map((r) => `${r.step}:${r.status}`), ['push:done', 'open:done', 'ready:done', 'push:done']);
  assert.match(e.cb('status'), /PR\s+PR #7 open · checks passing \(https:\/\/github\.com\/acme\/demo\/pull\/7\)|PR\s+PR #7 open/);
  assert.ok(gh.calls().some((c) => c.startsWith('pr view https://github.com/acme/demo/pull/7 --json state,mergedAt,mergeCommit,statusCheckRollup,reviewDecision,headRefOid')));
  assert.doesNotMatch(e.cb('attention'), /\[publish\]|\[pr-body-edited\]/);
});

test('privacy.names holds the push of a public repository until the name is gone, and never shows the name to the author or a scoped view', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      { match: 'Do not push it', do: [{ resetSoft: 'main' }, { commit: { file: 'draft.md', text: 'Built for a customer.\n', message: 'Draft' } }, { submit: { inputs: [] } }] },
      { match: 'draft the PR body', do: [{ say: 'drafting' }] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  assert.match(e.cbRaw({}, 'pref', 'set', '--initiative', 'demo', 'privacy.names', 'Zanzibar').out, /set only on a global or workspace layer/);
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'pref', 'set', 'privacy.names', 'Zanzibar').out, /pref set: this is the developer's action/);
  assert.match(e.cb('pref', 'set', 'privacy.names', 'Zanzibar, Atlantis'), /privacy\.names set on global: 2 names/);
  assert.match(e.cb('pref', 'show'), /privacy\.names\s+Zanzibar  \(global\)\n\s+Atlantis\n/);
  assert.doesNotMatch(e.cb('pref', 'show', '--workspace', 'acme'), /Zanzibar/);
  // Seeded: the author committed the name and submitted, and the review converged, with no session; the author's session then starts for the prompts after.
  const s = seededConverged(e, { task, files: [{ file: 'draft.md', text: 'Built for Zanzibar Corp.\n', message: 'Draft' }] });
  s.start('author');

  await e.tickUntil('the privacy prompt sent', () => sent(e, task, 'private') === 1);
  const att = e.cb('attention');
  assert.match(att, /\[private-name\] Initiative demo · demo\.1/);
  assert.match(att, /holds a name you marked private, in draft\.md:1 in commit [0-9a-f]{7};/);
  assert.match(att, /github\.com\/acme\/demo is public/);
  assert.match(att, /Names found: Zanzibar\n/);
  const scoped = e.cb('attention', '--workspace', 'acme');
  assert.match(scoped, /\[private-name\]/);
  assert.doesNotMatch(scoped, /Zanzibar/);
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /private-name/);
  // An agent's own views are scoped to its workspace (agent lanes): the item, never the name.
  const agent = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' };
  const own = e.cbRaw(agent, 'attention');
  assert.match(own.out, /\[private-name\]/);
  assert.doesNotMatch(own.out, /Zanzibar|Atlantis/);
  assert.doesNotMatch(e.cbRaw(agent, 'pref', 'show', '--for', 'demo.1').out, /Zanzibar|Atlantis/);
  assert.doesNotMatch(e.cb('log', task), /Zanzibar/);
  const held = followUps(e, task).find((h) => h.kind === 'private')!;
  assert.match(held.prompt, /Do not push it, and do not open a PR: the branch holds a name the developer marked private, and github\.com\/acme\/demo is public\./);
  assert.match(held.prompt, / {2}- draft\.md:1 in commit [0-9a-f]{7}\n/);
  assert.doesNotMatch(held.prompt, /Zanzibar/);
  assert.equal(sent(e, task, 'pr-body'), 0, 'no PR body is asked for while the name is there');
  // The author's own check reports places, not the name: run here in a checkout of the converged commit, since the author is already fixing it.
  const wt = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE role = 'author'")[0]!.worktree;
  const pinned = join(e.dir, 'pinned');
  e.git('worktree', 'add', '-q', '--detach', pinned, rows<{ commit_sha: string }>(e, "SELECT commit_sha FROM handoffs WHERE kind = 'private'")[0]!.commit_sha);
  const check = e.cbAt(pinned, 'private-check', '--task', task);
  assert.equal(check.status, 1);
  assert.match(check.out, /appears in:\n {2}- draft\.md:1 in commit [0-9a-f]{7}\n/);
  assert.doesNotMatch(check.out, /Zanzibar/);

  // The author removed it and resubmitted; the next convergence goes on to the PR body.
  await e.tickUntil('the fix submitted', () => rows(e, 'SELECT 1 FROM submissions WHERE task_id = ?', task).length === 2);
  s.review('converged');
  await e.tickUntil('the pr-body prompt sent', () => sent(e, task, 'pr-body') === 1);
  assert.doesNotMatch(e.cb('attention'), /private-name/);
  const clean = e.cbAt(wt, 'private-check', '--task', task);
  assert.equal(clean.status, 0, clean.out);
  assert.match(clean.out, /No private names found in each commit of feat\/demo that origin\/main, as last known here, does not hold/);
  assert.ok(gh.calls().some((c) => c === 'repo view acme/demo --json visibility'));

  // A private repository is not checked: names may appear there.
  gh.visibility('PRIVATE');
  e.git('config', 'remote.origin.url', 'https://github.com/acme/private.git');
  assert.match(e.cbAt(wt, 'private-check', '--task', task).out, /github\.com\/acme\/private is private, so private names may appear in it/);
});

type Held = { id: number; status: string; hold_reason: string | null };

/**
 * A pair task whose author asked the developer a plain question while its
 * review ran, the reviewer converged with the question open, and the
 * developer answered: the pass that took the answer in made both the answer
 * and a PR-body prompt for the author, the prompt first, with no session yet.
 * The author's session, once started, stays busy on the answer until the
 * test opens the gate answer-taken.
 */
function answeredWhileConverging(t: TestContext) {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'answered your question', do: [{ gate: 'answer-taken' }] },
      { match: 'draft the PR body', do: [{ say: 'drafting' }] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  const s = seededPair(e, task);
  s.commit('draft.md', 'draft v1\n', 'Draft');
  s.submit();
  const [{ agent_name: author }] = rows<{ agent_name: string }>(e, 'SELECT agent_name FROM participants WHERE id = ?', `${task}.author`) as [{ agent_name: string }];
  const asked = e.cbAt(s.worktree, 'ask', '--task', task, 'Keep the revision, or change the format of every message?', '--as', author);
  assert.equal(asked.status, 0, asked.out);
  s.review('converged');
  assert.equal(followUps(e, task).length, 0, 'no PR-body prompt while the question is open');
  const [qn] = rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = ? AND status = 'open'", task);
  e.cb('answer', `Q${qn!.id}`, 'Change the format of every message.');
  e.cb('tick');
  const handoff = (kind: string) => rows<Held>(e, 'SELECT id, status, hold_reason FROM handoffs WHERE task_id = ? AND kind = ?', task, kind)[0]!;
  assert.ok(handoff('pr-body').id < handoff('answer').id, 'the PR-body prompt was made first');
  /** The handoffs the author's session received, in order. */
  const received = () => agentEvents(prof).filter((x) => x.role === 'author' && x.event === 'prompt' && x.detail.startsWith('[callboard handoff')).map((x) => x.detail);
  return { e, prof, task, s, qid: qn!.id, handoff, received };
}

test('the answer to a session\'s question reaches it before the prompt that waited on the question, and that prompt waits until the session has taken the answer in', async (t) => {
  const { e, prof, s, qid, handoff, received } = answeredWhileConverging(t);
  // With no session yet, the prompt waits behind the answer, and attention lists only the answer: the prompt behind it asks nothing more of the developer.
  assert.equal(handoff('pr-body').hold_reason, `waiting: the answer to Q${qid} (H${handoff('answer').id}) goes first`);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`H${handoff('answer').id} answer to fake-author held: waiting: fake-author is planned`));
  assert.doesNotMatch(att, new RegExp(`H${handoff('pr-body').id} pr-body`));

  // Once the author's session is up, the answer goes first, and the PR-body prompt waits while the session works on it.
  s.start('author');
  await e.tickUntil('a prompt delivered', () => [handoff('answer'), handoff('pr-body')].some((h) => h.status === 'sent'));
  assert.equal(handoff('answer').status, 'sent');
  assert.equal(handoff('pr-body').status, 'pending');
  await waitFor('the author working on the answer', () => agentDid(prof, 'waiting', { role: 'author', detail: 'answer-taken' }) > 0);
  e.cb('tick');
  assert.equal(handoff('pr-body').status, 'pending');
  assert.match(handoff('pr-body').hold_reason ?? '', /^waiting: /);

  // Once the author has finished with the answer, the PR-body prompt goes.
  openGate(prof, 'answer-taken');
  await e.tickUntil('the PR-body prompt delivered', () => handoff('pr-body').status === 'sent');
  // Sent when tmux took the keys; the agent marks each prompt in its own time.
  await waitFor('both prompts received', () => received().length >= 2);
  assert.deepEqual(received(), [`[callboard handoff H${handoff('answer').id}]`, `[callboard handoff H${handoff('pr-body').id}]`]);
});

test('an answer whose send was interrupted before it was typed holds the prompt behind it until the developer resolves it, and is never resent by itself', async (t) => {
  const { e, prof, s, qid, handoff, received } = answeredWhileConverging(t);
  s.start('author');
  // Callboard stops after claiming the answer for sending, before typing it: the author's session never gets it.
  let crashed = false;
  for (let i = 0; i < 20 && !crashed; i++) crashed = e.cbRaw({ CALLBOARD_CRASH_AT: 'before-send', CALLBOARD_CRASH_ROLE: 'author' }, 'tick').status === 70;
  assert.ok(crashed, 'interruption fired');
  assert.equal(handoff('answer').status, 'sending');

  // With no evidence it arrived, the answer is uncertain, for the developer; the idle author gets nothing meanwhile.
  e.cb('tick');
  assert.equal(handoff('answer').status, 'uncertain');
  e.cb('tick');
  assert.equal(handoff('pr-body').status, 'pending');
  assert.equal(handoff('pr-body').hold_reason, `waiting: the answer to Q${qid} (H${handoff('answer').id}) goes first`);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[handoff-uncertain\\].*\\n\\s+H${handoff('answer').id} answer to fake-author: Callboard stopped while sending`));
  assert.doesNotMatch(att, new RegExp(`H${handoff('pr-body').id} pr-body`));
  assert.deepEqual(received(), []);

  // The developer resends it: the answer goes first, and the PR-body prompt after the author has taken it in.
  e.cb('handoff', 'resolve', `H${handoff('answer').id}`, '--resend');
  await e.tickUntil('the answer delivered', () => handoff('answer').status === 'sent');
  assert.equal(handoff('pr-body').status, 'pending');
  await waitFor('the author working on the answer', () => agentDid(prof, 'waiting', { role: 'author', detail: 'answer-taken' }) > 0);
  openGate(prof, 'answer-taken');
  await e.tickUntil('the PR-body prompt delivered', () => handoff('pr-body').status === 'sent');
  // Sent when tmux took the keys; the agent marks each prompt in its own time.
  await waitFor('both prompts received', () => received().length >= 2);
  assert.deepEqual(received(), [`[callboard handoff H${handoff('answer').id}]`, `[callboard handoff H${handoff('pr-body').id}]`]);
});
