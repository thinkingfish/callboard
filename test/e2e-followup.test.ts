// After convergence: Callboard tells the author each next step through to an
// open PR (journal entry, PR body, the developer's approval, push, PR number,
// catch-up push), once per converged round, and holds every push while a
// private name is in a public repository. Fake harness and a fake gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { basicInitiative, fakeGh, rows, setup, type Env } from './helpers.ts';

const FOLLOW_UPS = "('journal', 'pr-body', 'push', 'private', 'rebase', 'checks', 'pr-merged')";

function followUps(e: Env, task: string): { kind: string; trigger_key: string; status: string; prompt: string }[] {
  return rows(e, `SELECT kind, trigger_key, status, prompt FROM handoffs WHERE task_id = ? AND kind IN ${FOLLOW_UPS} ORDER BY id`, task);
}

const sent = (e: Env, task: string, kind: string) => followUps(e, task).filter((h) => h.kind === kind && h.status === 'sent').length;

test('a converged task goes from the journal entry to an open PR with its number, and nobody types into the author', async (t) => {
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
        { commit: { file: entry, text: '---\nstatus: active\n---\n# Demo\n', message: 'Open the journal entry' } },
        { submit: { inputs: ['spec.md'] } },
      ] },
      { match: 'close the engineering journal entry', do: [
        { commit: { file: entry, text: '---\nstatus: shipped\n---\n# Demo\nMerged from feat/demo.\n', message: 'Close the journal entry' } },
        { submit: { inputs: [entry] } },
      ] },
      { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
      { match: 'answered your PR-body question', do: [
        { push: true },
        { pr: 'https://github.com/acme/demo/pull/7' },
        { commit: { file: entry, text: '---\nstatus: shipped\n---\n# Demo\nMerged from feat/demo (#7).\n', message: 'Name PR #7 in the journal entry' } },
        { submit: { inputs: [] } },
      ] },
      { match: 'is open, and the reviewed commits now go to it', do: [{ push: true }] },
    ],
    reviewer: [
      { match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] },
      ...[1, 2, 3].map(() => ({ match: 'answered in round', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Catch-up reviewed; nothing actionable.' } }] })),
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  gh.pr(7, { head: '@refs/remotes/origin/feat/demo', checks: 'pending' });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  // Convergence: close the journal entry first; its catch-up converging brings the PR-body ask.
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length === 1);
  const journal = followUps(e, task).find((h) => h.kind === 'journal')!;
  assert.match(journal.prompt, /^\[callboard handoff H\d+\]\nYour review converged: fake-reviewer signed round 1 on feat\/demo/);
  assert.match(journal.prompt, new RegExp(`1\\. Close ${entry} with the engineering-journal skill`));
  assert.match(journal.prompt, /callboard submit --task demo\.1 --revision HEAD --input docs\/journal\/2026-11-29-demo\.md/);
  const body = followUps(e, task).find((h) => h.kind === 'pr-body')!;
  assert.match(body.prompt, /No PR is open yet, and the journal entry is closed\./);
  assert.match(body.prompt, /Draft the PR body with the pr-guide skill, and write it to .*\/pr-bodies\/feat-demo\.md/);
  assert.match(body.prompt, /callboard private-check --task demo\.1 --file /);
  assert.match(body.prompt, /callboard ask --task demo\.1 --kind pr-body --file \S+pr-bodies\/feat-demo\.md "/);
  // One flow with the decision dialog: a pr-body question with Callboard's copy of the body.
  const [qn] = rows<{ id: number; text: string; kind: string }>(e, "SELECT id, text, kind FROM questions WHERE status = 'open'");
  assert.equal(qn!.kind, 'pr-body');
  assert.match(qn!.text, /^PR body for feat\/demo is ready for your approval\. Approving it also approves pushing feat\/demo/);
  const [copy] = rows<{ path: string; text: string }>(e, 'SELECT path, text FROM documents WHERE question_id = ?', qn!.id);
  assert.match(copy!.text, /The change on feat\/demo/);
  assert.match(e.cb('attention'), /\[decision\] Initiative demo · demo\.1/);

  // The developer's one answer: the author pushes, opens the PR, records it, and names it in the journal.
  e.cb('answer', `Q${qn!.id}`, 'open it');
  await e.tickUntil('the push prompt sent and the PR polled', () => sent(e, task, 'push') === 1 && rows(e, 'SELECT 1 FROM prs WHERE task_id = ? AND head_oid IS NOT NULL', task).length === 1
    && e.git('rev-parse', 'refs/remotes/origin/feat/demo') === e.git('rev-parse', 'feat/demo'));
  const answer = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer'")[0]!.prompt;
  assert.match(answer, /The developer answered your PR-body question Q1 on task demo\.1\.\nQuestion: PR body for feat\/demo/);
  assert.match(answer, /gh pr create --base main --head feat\/demo --title "[^"]+" --body-file /);
  assert.ok(answer.includes(`--body-file ${copy!.path}\n`), 'the PR opens with the approved copy');
  assert.match(answer, /callboard pr --task demo\.1 --url <the URL gh printed>/);
  const push = followUps(e, task).find((h) => h.kind === 'push')!;
  assert.match(push.prompt, /PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) is open/);
  assert.match(push.prompt, /2\. Push: git push origin feat\/demo\n/);
  assert.match(e.git('show', `feat/demo:${entry}`), /\(#7\)/);
  assert.equal(rows(e, 'SELECT number FROM prs WHERE task_id = ?', task)[0]!['number' as never], 7);

  // Every follow-up went once, through the handoff path: no typed hold, nothing to release.
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(followUps(e, task).map((h) => `${h.kind}:${h.status}`), ['journal:sent', 'pr-body:sent', 'push:sent']);
  assert.equal(rows(e, 'SELECT 1 FROM participants WHERE typed_at IS NOT NULL').length, 0);
  assert.equal(rows(e, "SELECT 1 FROM questions").length, 1, 'the developer answered one question');
  assert.match(e.cb('status'), /PR\s+PR #7 open · checks running \(https:\/\/github\.com\/acme\/demo\/pull\/7\)/);
  assert.ok(gh.calls().some((c) => c.startsWith('pr view https://github.com/acme/demo/pull/7 --json state,mergedAt,mergeCommit,statusCheckRollup,reviewDecision,headRefOid')));
});

test('privacy.names holds the push of a public repository until the name is gone, and never shows the name to the author or a scoped view', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'Built for Zanzibar Corp.\n', message: 'Draft' } }, { submit: { inputs: [] } }] },
      { match: 'Do not push it', do: [{ resetSoft: 'main' }, { commit: { file: 'draft.md', text: 'Built for a customer.\n', message: 'Draft' } }, { submit: { inputs: [] } }] },
      { match: 'draft the PR body', do: [{ say: 'drafting' }] },
    ],
    reviewer: [
      { match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] },
      { match: 'answered in round', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  assert.match(e.cbRaw({}, 'pref', 'set', '--initiative', 'demo', 'privacy.names', 'Zanzibar').out, /set only on a global or client layer/);
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'pref', 'set', 'privacy.names', 'Zanzibar').out, /pref set: this is the developer's action/);
  assert.match(e.cb('pref', 'set', 'privacy.names', 'Zanzibar, Atlantis'), /privacy\.names set on global: 2 names/);
  assert.match(e.cb('pref', 'show'), /privacy\.names\s+Zanzibar  \(global\)\n\s+Atlantis\n/);
  assert.doesNotMatch(e.cb('pref', 'show', '--client', 'acme'), /Zanzibar/);
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  await e.tickUntil('the privacy prompt sent', () => sent(e, task, 'private') === 1);
  const att = e.cb('attention');
  assert.match(att, /\[private-name\] Initiative demo · demo\.1/);
  assert.match(att, /holds a name you marked private, in draft\.md:1 in commit [0-9a-f]{7};/);
  assert.match(att, /github\.com\/acme\/demo is public/);
  assert.match(att, /Names found: Zanzibar\n/);
  const scoped = e.cb('attention', '--client', 'acme');
  assert.match(scoped, /\[private-name\]/);
  assert.doesNotMatch(scoped, /Zanzibar/);
  assert.doesNotMatch(e.cb('attention', '--client', 'other'), /private-name/);
  // An agent's own views are scoped to its client (agent lanes): the item, never the name.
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
  await e.tickUntil('the pr-body prompt sent', () => sent(e, task, 'pr-body') === 1);
  assert.doesNotMatch(e.cb('attention'), /private-name/);
  const clean = e.cbAt(wt, 'private-check', '--task', task);
  assert.equal(clean.status, 0, clean.out);
  assert.match(clean.out, /No private names found in each commit of feat\/demo since main/);
  assert.ok(gh.calls().some((c) => c === 'repo view acme/demo --json visibility'));

  // A private repository is not checked: names may appear there.
  gh.visibility('PRIVATE');
  e.git('config', 'remote.origin.url', 'https://github.com/acme/private.git');
  assert.match(e.cbAt(wt, 'private-check', '--task', task).out, /github\.com\/acme\/private is private, so private names may appear in it/);
});

test('private-check runs where Callboard\'s home is read-only, as in a Codex sandbox, with or without a WAL', (t) => {
  const e = setup(t);
  fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', 'privacy.names', 'Atlantis');
  e.git('checkout', '-q', '-b', 'feat/demo');
  writeFileSync(join(e.repo, 'Zanzibar-notes.md'), 'notes\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'Notes');
  const db = join(e.home, 'callboard.db');
  const files = () => [db, `${db}-wal`, `${db}-shm`].filter((f) => existsSync(f));
  const deny = () => {
    for (const f of files()) chmodSync(f, 0o444);
    chmodSync(e.home, 0o555);
  };
  const allow = () => {
    chmodSync(e.home, 0o755);
    for (const f of files()) chmodSync(f, 0o644);
  };
  const check = () => {
    deny();
    try {
      // Writes are denied: a command that opens the database to write fails.
      assert.match(e.cbRaw({}, 'status').out, /readonly database|unable to open/);
      return e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author` }, 'private-check', '--task', task);
    } finally {
      allow();
    }
  };
  // A writer holds the database open, as the watcher does, and its change to the list is only in the WAL so far:
  // the check finds the name only if it reads the WAL.
  const w = new DatabaseSync(db);
  w.exec('PRAGMA wal_autocheckpoint = 0');
  w.prepare("UPDATE prefs SET value = 'Zanzibar' || char(10) || 'Atlantis' WHERE key = 'privacy.names'").run();
  assert.ok(existsSync(`${db}-wal`) && existsSync(`${db}-shm`));
  let live: { status: number | null; out: string };
  try {
    live = check();
  } finally {
    w.close();
  }
  assert.equal(live.status, 1, live.out);
  assert.match(live.out, /appears in:\n {2}- the path <private>-notes\.md in commit [0-9a-f]{7}\n/);
  assert.doesNotMatch(live.out, /zanzibar/i);

  // No writer open, everything in the main file: no -wal or -shm to read through.
  assert.ok(!existsSync(`${db}-wal`) && !existsSync(`${db}-shm`), 'the last connection to close removed them');
  const quiet = check();
  assert.equal(quiet.status, 1, quiet.out);
  assert.match(quiet.out, /the path <private>-notes\.md/);
});
