// The console's view model (src/board.ts): the repository view across
// initiatives, worktree verdicts, the --workspace filter, and agreement with
// status and attention, whose code it reuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, logEvent, now } from '../src/db.ts';
import { run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { PR_LIMIT, attachOf, buildBoard, itemParticipant, ciState, consoleAct, githubRepo, mergePrSearches, parsePrs, prSearchUrl, type RepoPrs } from '../src/board.ts';
import { attention, attentionText, staleReport, statusText, type AttentionItem } from '../src/view.ts';
import { ROOT, fileTempDir } from './helpers.ts';

const dir = fileTempDir();
// This home's own, so the tick lock that attention and status read is never the developer's.
process.env['CALLBOARD_HOME'] = dir;
const repo = join(dir, 'repo');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 't@example.invalid');
git(repo, 'config', 'user.name', 'T');
git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: 'pipe' });
writeFileSync(join(repo, '.git', 'info', 'exclude'), '.callboard-worktrees/\n');
const wt = (name: string) => join(repo, '.callboard-worktrees', name);

// Sessions are not real here: no tmux session exists for a ref unless a test puts it in `live`.
const live = new Map<string, { launchId: number | null; alive: boolean }>();
const inspect = (ref: string) => (live.has(ref) ? { tag: '', screen: '', rawScreen: '', exitStatus: live.get(ref)!.alive ? null : 1, ...live.get(ref)! } : null);
const adapter = { name: 'tmux', inspect, status: inspect, attachCommand: (ref: string) => `tmux attach -t '=${ref}'`, sessions: () => new Map() } as unknown as TmuxAdapter;
const db = openDb(join(dir, 'callboard.db'));
const c: Ctx = { db, adapter, out: () => {} };

for (const client of ['acme', 'globex']) run(db, 'INSERT INTO clients (name, fake_profile) VALUES (?, ?)', client, dir);
const initiative = (id: string, client: string) => {
  run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', id, `Initiative ${id}`, client, `goal of ${id}`, now());
  run(db, 'INSERT INTO repos (initiative_id, path) VALUES (?, ?)', id, repo);
};
const task = (id: string, ini: string, branch: string, title: string) =>
  run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, ini, repo, branch, 'main', title, now());
const participant = (id: string, taskId: string, role: string, worktree: string, status: string, created: number | null, ref: string | null = null) =>
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, adapter_ref, worktree_created)
           VALUES (?, ?, ?, 'fake', ?, ?, ?, ?, 'idle', ?, ?)`, id, taskId, role, worktree, `fake-${role}`, dir, status, ref, created);

// Two initiatives of one workspace work in the same repository; a third workspace works there too.
initiative('one', 'acme');
initiative('two', 'acme');
initiative('hush', 'globex');
task('one.1', 'one', 'feat/one', 'First of one');
task('two.1', 'two', 'feat/two', 'First of two');
task('hush.1', 'hush', 'hush-branch', 'Hush title');
// As planTask records it; hush.1 was never planned from a template.
for (const [id, name, shape] of [['one.1', 'fakepair', 'pair'], ['two.1', 'solo', 'solo']] as const) {
  run(db, 'UPDATE tasks SET template = ? WHERE id = ?', name, id);
  logEvent(db, 'plan', `launch plan from template ${name} (${shape})`, { task: id });
}

// one.1's author works in a worktree Callboard made.
git(repo, 'worktree', 'add', '-q', '-b', 'feat/one', wt('feat-one-author'), 'main');
participant('one.1.author', 'one.1', 'author', wt('feat-one-author'), 'running', 1, 'cbxx-one-1-author-L1');
participant('one.1.reviewer', 'one.1', 'reviewer', wt('feat-one-reviewer'), 'planned', null);
participant('two.1.worker', 'two.1', 'worker', wt('feat-two-worker'), 'planned', null);
// one.2 closed, and its author's worktree was kept: it has uncommitted work.
task('one.2', 'one', 'feat/old', 'Old work');
run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned', close_reason = 'superseded' WHERE id = 'one.2'", now());
git(repo, 'worktree', 'add', '-q', '-b', 'feat/old', wt('feat-old-author'), 'main');
writeFileSync(join(wt('feat-old-author'), 'notes.md'), 'unsaved\n');
participant('one.2.author', 'one.2', 'author', wt('feat-old-author'), 'ended', 1);
// The other workspace's worktree, and one nobody recorded.
git(repo, 'worktree', 'add', '-q', '-b', 'hush-branch', wt('hush-branch-author'), 'main');
participant('hush.1.author', 'hush.1', 'author', wt('hush-branch-author'), 'planned', 1);
git(repo, 'worktree', 'add', '-q', '--detach', wt('by-hand'), 'main');
// The developer's primary checkout has work in progress.
writeFileSync(join(repo, 'scratch.txt'), 'mine\n');
// A question from one.1's author.
run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('one.1', 'one.1.author', 'Per request or per operation?', 'open', ?)", now());

test('the repository view lists tasks from both initiatives, its worktrees and why each is there, and the primary checkout', () => {
  const prs: RepoPrs = { yours: { status: 'ok', note: 'stub', prs: [] }, review: { status: 'loading', note: 'stub', prs: [] } };
  const b = buildBoard(c, { prs: () => prs });
  assert.equal(b.repos.length, 1);
  const r = b.repos[0]!;
  assert.equal(r.key, 'repo');
  assert.equal(r.bridge, 4);
  assert.deepEqual(r.initiatives, ['hush', 'one', 'two']);
  assert.deepEqual(r.tasks.map((t) => [t.id, t.initiative, t.branch, t.template, t.state]), [
    ['one.1', 'one', 'feat/one', 'fakepair', 'you'],
    ['two.1', 'two', 'feat/two', 'solo', 'planned'],
    ['hush.1', 'hush', 'hush-branch', 'pair', 'planned'],
  ]);
  const w = Object.fromEntries(r.worktrees.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(w).sort(), ['by-hand', 'feat-old-author', 'feat-one-author', 'hush-branch-author']);
  assert.equal(w['feat-one-author']!.kind, 'in-use');
  assert.equal(w['feat-one-author']!.created, 'callboard');
  assert.equal(w['feat-one-author']!.why, 'author of one.1 (running/idle)');
  assert.equal(w['feat-old-author']!.kind, 'left-over');
  assert.equal(w['feat-old-author']!.task, 'one.2');
  assert.match(w['feat-old-author']!.why, /^one\.2 closed \S+ ago; kept: 1 uncommitted or untracked path \(git -C .*feat-old-author status\)$/);
  assert.equal(w['by-hand']!.kind, 'unrecorded');
  assert.equal(w['by-hand']!.head, `detached at ${git(repo, 'rev-parse', 'main').slice(0, 10)}`);
  assert.deepEqual(r.sessions.map((s) => [s.participant, s.attach]), [['one.1.author', "tmux attach -t '=cbxx-one-1-author-L1'"]]);
  assert.equal(r.primary.branch, 'main');
  assert.deepEqual(r.primary.paths, ['scratch.txt']);
  assert.match(r.primary.warning!, /primary checkout has 1 uncommitted or untracked path: .*agents must not touch it/);
  assert.equal(r.remote, null);
  assert.equal(r.prs, prs, 'the PR sections come from the lookup the console passes');
  // Without a lookup, both sections say so instead of fetching.
  const none = buildBoard(c).repos[0]!.prs;
  assert.deepEqual([none.yours.status, none.review.status], ['unavailable', 'unavailable']);
  // Closed tasks are not open work: one.2 is only its left-over worktree.
  assert.ok(!b.tasks.some((t) => t.id === 'one.2'));
});

test('once its worktree is clean and merged, a left-over worktree is one close would remove', () => {
  rmSync(join(wt('feat-old-author'), 'notes.md'));
  const w = buildBoard(c).repos[0]!.worktrees.find((x) => x.name === 'feat-old-author')!;
  assert.match(w.why, /^one\.2 closed \S+ ago; close would remove it now \(clean; [0-9a-f]{10} is merged into main\): callboard close one\.2$/);
  writeFileSync(join(wt('feat-old-author'), 'notes.md'), 'unsaved\n');
});

test('with a workspace, the board carries nothing of another workspace', () => {
  const all = JSON.stringify(buildBoard(c));
  assert.match(all, /hush/);
  const b = buildBoard(c, { client: 'acme' });
  const json = JSON.stringify(b);
  for (const secret of ['hush', 'Hush', 'globex']) assert.ok(!json.includes(secret), `the acme board names ${secret}`);
  // Its own color, and nothing that says how many others there are, or theirs.
  assert.deepEqual(b.clients.map((x) => [x.name, x.color]), [['acme', 'blue']]);
  assert.deepEqual(buildBoard(c).clients.map((x) => [x.name, x.color]), [['acme', 'blue'], ['globex', 'orange']]);
  assert.ok(!json.includes('orange'), "nor the other's color");
  // Each item says its workspace, for the dialog that acts on it.
  assert.deepEqual([...new Set(b.attention.map((i) => i.workspace))], ['acme']);
  assert.deepEqual(b.streams.map((s) => s.id), ['one', 'two']);
  const r = b.repos[0]!;
  assert.deepEqual(r.initiatives, ['one', 'two']);
  // A worktree nobody recorded may be anyone's, so a workspace's board leaves it out.
  assert.deepEqual(r.worktrees.map((w) => w.name).sort(), ['feat-old-author', 'feat-one-author']);
  assert.equal(buildBoard(c, { client: 'nobody' }).repos.length, 0);
});

test('the board agrees with status and attention: the same stage, next step, session lines, and items', () => {
  // A submission accepted with a warning: not on the task's branch.
  run(db, `INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at, warning)
           VALUES ('one.1', 'abc1234', 'abc1234abc1234abc1234abc1234abc1234abc1', '[]', 0, ?, 'abc1234 is not on feat/one')`, now());
  const b = buildBoard(c);
  const status = statusText(c);
  for (const t of b.tasks) {
    if (t.id !== 'hush.1') assert.ok(status.includes(`branch ${t.branch}, template ${t.template}`), `status shows ${t.id}'s template ${t.template}`);
    assert.ok(status.includes(`    Stage   ${t.stage}\n`), `status shows ${t.id}'s stage "${t.stage}"`);
    assert.ok(status.includes(`    Next    ${t.next}\n`), `status shows ${t.id}'s next step`);
    for (const s of t.sessions) {
      assert.ok(status.includes(`${s.role.padEnd(8)} ${s.line}\n`), `status shows ${s.id} as "${s.line}"`);
      assert.ok(status.includes(`             ${s.waiting}\n`), `status shows what ${s.id} waits for`);
    }
  }
  assert.deepEqual(b.attention.filter((i) => !i.idle).map((i) => i.key), attention(c).map((i) => i.key));
  const one = b.tasks.find((t) => t.id === 'one.1')!;
  assert.equal(one.who, 'you');
  assert.deepEqual(one.thread.map((r) => [r.label.replace(/^S\d+$/, 'Sn'), r.tone]), [['Q1', 'hold'], ['Sn', 'hold']]);
  assert.match(one.thread[0]!.text, /^Per request or per operation\? \(open\)$/);
  assert.equal(one.thread[1]!.text, 'submitted abc1234abc, 0 inputs; warning: abc1234 is not on feat/one');
  const author = one.sessions.find((s) => s.role === 'author')!;
  assert.equal(author.canType, true);
  assert.equal(author.attach, "tmux attach -t '=cbxx-one-1-author-L1'");
  assert.equal(one.sessions.find((s) => s.role === 'reviewer')!.canType, false, 'a planned session has nothing to type into');
  assert.equal(b.counts.decisions, 1);
  assert.equal(b.counts.live, 1);
  const decision = b.attention.find((i) => i.kind === 'decision')!;
  assert.deepEqual(decision.act, { command: 'answer Q1 ', run: null });
  const warning = b.attention.find((i) => i.kind === 'submission-warning')!;
  assert.match(warning.text, /^S\d+ \(abc1234, commit abc1234abc\): abc1234 is not on feat\/one\.$/);
  assert.deepEqual(warning.act, { command: null, run: warning.action });
});

test("an answered question's row carries the answer recorded, which the dialog compares with what it sent; an open one carries none", () => {
  const row = () => { const r = buildBoard(c).tasks.find((t) => t.id === 'one.1')!.thread.find((x) => x.label === 'Q1')!; return [r.status, r.answer]; };
  assert.deepEqual(row(), ['open', undefined]);
  run(db, "UPDATE questions SET status = 'answered', answer = 'per request', answered_via = 'callboard' WHERE id = 1");
  try {
    assert.deepEqual(row(), ['answered', 'per request']);
  } finally {
    run(db, "UPDATE questions SET status = 'open', answer = NULL, answered_via = NULL WHERE id = 1");
  }
});

test('each attention item maps to a console command or to the shell command it needs', () => {
  const item = (kind: string, key: string): AttentionItem => ({ key, kind, initiative: 'I', task: 'x.1', text: '', action: `do ${kind}`, at: null });
  assert.deepEqual(consoleAct(item('decision', 'decision:Q7')), { command: 'answer Q7 ', run: null });
  assert.deepEqual(consoleAct(item('typed', 'typed:x.1.reviewer:000-hook-ab.json')), { command: 'release x.1.reviewer', run: null });
  assert.deepEqual(consoleAct(item('converged', 'converged:x.1:3')), { command: 'ack x.1', run: null });
  assert.deepEqual(consoleAct(item('advisor', 'advisor:B3')), { command: 'briefing x.1', run: null }, 'the briefing pane, while the task is on the board');
  assert.deepEqual(consoleAct(item('advisor', 'advisor:B3'), true), { command: null, run: item('advisor', 'advisor:B3').action }, 'closed: the terminal reads it');
  assert.deepEqual(consoleAct(item('finished', 'finished:x.1:R2')), { command: 'ack x.1', run: null });
  assert.deepEqual(consoleAct(item('no-go', 'no-go:x.1:R3')), { command: 'ack x.1', run: null });
  assert.deepEqual(consoleAct(item('hold-no-verdict', 'hold-no-verdict:x.1:4')), { command: 'verdict x.1 4 ', run: null });
  assert.deepEqual(consoleAct(item('hold-round-cap', 'hold-round-cap:x.1:9')), { command: 'cap x.1 ', run: null });
  assert.deepEqual(consoleAct(item('close-left', 'close-left:x.1.author:L3')), { command: 'close x.1', run: null });
  assert.deepEqual(consoleAct({ ...item('waiting: memory', 'waiting:x.1:2026-11-29T14:00:00.000Z'), action: 'start it now: callboard start x.1 --role reviewer --force' }), { command: 'start x.1 --role reviewer --force', run: null });
  assert.deepEqual(consoleAct(item('permission', 'permission:x.1.author:t')), { command: null, run: 'do permission' });
  // [advisor-full]: the one busy session named, or several for you to pick from.
  const full = (action: string): AttentionItem => ({ ...item('advisor-full', 'advisor-full:acme'), task: '-', action });
  assert.deepEqual(consoleAct(full('callboard advisor free advisor-acme.advisor; or: callboard pref set --workspace acme advisor.max-sessions 2')), { command: 'advisor free advisor-acme.advisor', run: null });
  assert.deepEqual(consoleAct(full('callboard advisor free <session> (advisor-acme.advisor, advisor-acme-2.advisor)')), { command: 'advisor free ', run: null });
  assert.deepEqual(consoleAct(item('relay', 'relay:x.1:round:2')), { command: null, run: 'do relay' });
});

test('pull requests: GitHub remotes only, with one CI state per pull request', () => {
  assert.equal(githubRepo('github.com/iopsystems/skills-mcp'), 'iopsystems/skills-mcp');
  assert.equal(githubRepo('gitlab.com/a/b'), null);
  assert.equal(githubRepo(null), null);
  assert.equal(ciState([]), 'none');
  assert.equal(ciState(null), 'none');
  assert.equal(ciState([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'StatusContext', state: 'SUCCESS' }]), 'passing');
  assert.equal(ciState([{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }, { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }]), 'pending');
  assert.equal(ciState([{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }, { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }]), 'failing');
  assert.equal(ciState([{ __typename: 'StatusContext', state: 'PENDING' }]), 'pending');
  assert.equal(ciState([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'passing');
  const prs = parsePrs(JSON.stringify([
    { number: 12, title: 'Web console', headRefName: 'console-web', isDraft: false, url: 'https://github.com/o/r/pull/12', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    { number: 13, title: 'Other', headRefName: 'elsewhere', isDraft: true, url: 'https://github.com/o/r/pull/13', statusCheckRollup: [] },
  ]), [{ id: 'callboard.12', branch: 'console-web' }]);
  assert.deepEqual(prs.map((p) => [p.number, p.task, p.ci, p.draft]), [[12, 'callboard.12', 'passing', false], [13, null, 'none', true]]);
});

test('a section\'s searches merge: each pull request once, newest first, at most PR_LIMIT, and the searches that had more', () => {
  const pr = (n: number) => ({ number: n, title: `#${n}`, headRefName: `b${n}`, isDraft: false, url: `https://github.com/o/r/pull/${n}`, statusCheckRollup: [] });
  const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => pr(from + i));
  // In both searches: once. Left out (your own): not at all.
  const small = mergePrSearches('o/r', [{ query: 'a', rows: [pr(3), pr(7)] }, { query: 'b', rows: [pr(7), pr(5), pr(9)] }], new Set([9]));
  assert.deepEqual(small.rows.map((r) => r.number), [7, 5, 3]);
  assert.deepEqual(small.more, []);
  // A search that answered PR_LIMIT + 1 was cut: its search on GitHub has the rest.
  const cut = mergePrSearches('o/r', [{ query: 'review-requested:@me -author:@me', rows: range(1, PR_LIMIT + 1) }, { query: 'b', rows: [pr(500)] }]);
  assert.equal(cut.rows.length, PR_LIMIT);
  assert.equal(cut.rows[0]!.number, 500);
  assert.deepEqual(cut.more, ['https://github.com/o/r/pulls?q=is%3Apr%20is%3Aopen%20review-requested%3A%40me%20-author%3A%40me']);
  // One search was cut, and an older one only the other found falls out of the limit: both searches list what is not shown.
  const older = mergePrSearches('o/r', [{ query: 'a', rows: range(100, PR_LIMIT + 1) }, { query: 'b', rows: [pr(1)] }]);
  assert.deepEqual([older.rows[0]!.number, older.rows.at(-1)!.number], [150, 101]);
  assert.deepEqual(older.more, [prSearchUrl('o/r', 'a'), prSearchUrl('o/r', 'b')]);
  // Neither was cut, but together they are over the limit: the search whose rows were left out (#10 to #1 of a).
  const over = mergePrSearches('o/r', [{ query: 'a', rows: range(1, 30) }, { query: 'b', rows: range(100, 30) }]);
  assert.equal(over.rows.length, PR_LIMIT);
  assert.deepEqual(over.more, [prSearchUrl('o/r', 'a')]);
});

test('a no-go solo report shows as no-go, not finished: the task state, who moves, the thread row, and the attention item', () => {
  // Last: it gives two.1 reports, which the tests above do not expect.
  const report = (outcome: string) => run(db, 'INSERT INTO reports (task_id, by_participant, text, at, outcome) VALUES (?, ?, ?, ?, ?)',
    'two.1', 'two.1.worker', outcome === 'no-go' ? 'Could not build: cargo fails.\nMechanism: E0433.' : 'Installed.\n', now(), outcome);
  report('done');
  let two = buildBoard(c).tasks.find((t) => t.id === 'two.1')!;
  assert.deepEqual([two.state, two.who], ['finished', 'finished']);
  assert.deepEqual(two.thread.map((r) => [r.label, r.text, r.tone]), [['R1', 'report from the worker (not acknowledged)', 'go']]);

  run(db, "UPDATE reports SET superseded_at = ? WHERE task_id = 'two.1'", now()); // As reopen does.
  report('no-go');
  const b = buildBoard(c);
  two = b.tasks.find((t) => t.id === 'two.1')!;
  assert.deepEqual([two.state, two.who], ['no-go', 'no-go']);
  assert.match(two.stage, /^solo: no-go, report R2 /);
  // The stage ends with how long ago the report came, which can tick between the two calls.
  assert.match(statusText(c), /\n {4}Stage {3}solo: no-go, report R2 /, 'status shows the same stage');
  assert.deepEqual(two.thread.map((r) => [r.label, r.text, r.tone]),
    [['R1', 'report from the worker (superseded)', 'dim'], ['R2', 'no-go report from the worker (not acknowledged)', 'bad']]);
  const item = b.attention.find((i) => i.task === 'two.1')!;
  assert.equal(item.kind, 'no-go');
  assert.match(item.text, /is a no-go: fake-worker could not do the chore\. Report R2: Could not build: cargo fails\.$/);
  assert.deepEqual(item.act, { command: 'ack two.1', run: null });
  // The console's report dialog: the item and the timeline row carry the report, whole, with where it stands.
  assert.deepEqual({ ...item.report!, when: '', at: '' }, {
    id: 2, task: 'two.1', title: two.title, name: two.name, attach: { command: null, note: "worker fake-worker's session has not started, so there is nothing to attach to yet; to start it: callboard start two.1" }, worker: 'fake-worker', outcome: 'no-go', at: '', when: '',
    state: 'not acknowledged yet', acked: false, superseded: false, text: 'Could not build: cargo fails.\nMechanism: E0433.', cut: 0,
  });
  assert.deepEqual(two.thread.map((r) => [r.report!.id, r.report!.superseded, r.report!.state.split(' at ')[0]]), [[1, true, 'superseded when the task reopened'], [2, false, 'not acknowledged yet']]);
  assert.equal(two.thread[1]!.body, undefined, 'the dialog shows the report, not the row');
  // An ack or close bound to a report (--report, as the dialog sends it) acts only on the task's latest, unless it reopened since.
  assert.equal(staleReport(db, 'two.1', 2), null);
  assert.equal(staleReport(db, 'two.1', 1), "report R1 is not two.1's latest: R2 came after it; read R2 first (callboard report show two.1)");
  assert.equal(staleReport(db, 'two.1', 9), 'two.1 has no report R9');
  assert.equal(staleReport(db, 'one.1', 2), 'one.1 has no report R2', "another task's report");
  run(db, "UPDATE reports SET superseded_at = ? WHERE id = 2", now());
  assert.match(staleReport(db, 'two.1', 2)!, /^report R2 was superseded when two\.1 reopened at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; its worker is working again$/);
  run(db, 'UPDATE reports SET superseded_at = NULL WHERE id = 2');
  assert.match(item.action, /^read it in the console, where a on this \[no-go\] item opens it with Acknowledge and Close the task; or in a terminal: callboard report show two\.1/);
});

test('a workstream with no open task and nothing that needs you is quiet, with its closed tasks and last activity', () => {
  run(db, "INSERT INTO initiatives (id, name, client, goal, created_at) VALUES ('calm', 'Calm', 'acme', 'g', '2026-11-01T00:00:00.000Z')");
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at, closed_at, outcome) VALUES ('calm.1', 'calm', ?, 'calm-1', 'main', 'Done', '2026-11-02T00:00:00.000Z', '2026-11-03T00:00:00.000Z', 'converged')", repo);
  const streams = () => buildBoard(c).streams;
  const calm = streams().find((s) => s.id === 'calm')!;
  assert.deepEqual({ tasks: calm.tasks, closed: calm.closed, last: calm.last, quiet: calm.quiet }, { tasks: [], closed: 1, last: '2026-11-03T00:00:00.000Z', quiet: true });
  assert.match(calm.lastAgo, /ago$/);
  // one has an open task (and one closed): not quiet.
  const one = streams().find((s) => s.id === 'one')!;
  assert.deepEqual({ closed: one.closed, quiet: one.quiet }, { closed: 1, quiet: false });
  // A task opens in calm: it is busy again.
  task('calm.2', 'calm', 'calm-2', 'Again');
  const busy = streams().find((s) => s.id === 'calm')!;
  assert.deepEqual({ tasks: busy.tasks, quiet: busy.quiet }, { tasks: ['calm.2'], quiet: false });
  assert.ok(busy.last > '2026-11-03', 'the new task is its last activity');
  run(db, "UPDATE tasks SET closed_at = ? WHERE id = 'calm.2'", now());
});

test("a workstream's counts of its open tasks add up to them, in the words of each task's stage", () => {
  run(db, "INSERT INTO initiatives (id, name, client, goal, created_at) VALUES ('sums', 'Sums', 'acme', 'g', ?)", now());
  for (const n of [1, 2, 3, 4, 5]) task(`sums.${n}`, 'sums', `sums-${n}`, `Sum ${n}`);
  participant('sums.1.worker', 'sums.1', 'worker', wt('sums-1'), 'running', null, 'cbxx-sums-1');
  logEvent(db, 'launch', 'started', { task: 'sums.1' });
  // sums.2 waits for sums.1; sums.3 waits for nothing; sums.4 is held; sums.5 is parked.
  run(db, "INSERT INTO task_after (task_id, after, at) VALUES ('sums.2', 'sums.1', ?)", now());
  run(db, "UPDATE tasks SET held_at = ? WHERE id = 'sums.4'", now());
  run(db, "UPDATE tasks SET park_requested_at = ?, parked_at = ?, parked_how = 'park' WHERE id = 'sums.5'", now(), now());
  const b = buildBoard(c);
  const s = b.streams.find((x) => x.id === 'sums')!;
  const why = JSON.stringify(b.tasks.filter((t) => t.initiative === 'sums').map((t) => [t.id, t.state, t.stage]));
  assert.deepEqual(s.counts, [['running', 1], ['queued', 1], ['ready', 1], ['held', 1], ['parked', 1]], why);
  for (const x of b.streams) assert.equal(x.counts.reduce((n, [, k]) => n + k, 0), x.tasks.length, x.id);
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE initiative_id = 'sums'", now());
});

test("a task's PR carries its number and state in words, and headings in status and attention show the numbers beside the task's ID", () => {
  const url = 'https://github.com/acme/demo/pull/198';
  run(db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, state, draft) VALUES ('one.1', ?, 'acme/demo', 198, ?, 'OPEN', 1)", url, now());
  const q1 = run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('one.1', 'one.1.author', 'Which way?', 'open', ?)", now()).lastId;
  const ref = () => buildBoard(c).tasks.find((t) => t.id === 'one.1')!.pr!;
  assert.deepEqual({ ref: ref().ref, url: ref().url }, { ref: '#198 draft', url });
  const it = buildBoard(c).attention.find((i) => i.key === `decision:Q${q1}`)!;
  assert.deepEqual({ ref: it.ref, pr: it.pr }, { ref: `Q${q1}`, pr: { ref: '#198 draft', url } });
  const name = buildBoard(c).tasks.find((t) => t.id === 'one.1')!.name;
  assert.ok(attentionText(c).includes(`[decision] Initiative one · one.1 · Q${q1} · #198 draft · ${name} · `), attentionText(c));
  assert.ok(statusText(c).includes(`  ▸ one.1 · #198 draft  ${name}  (`), statusText(c));
  for (const [state, draft, word] of [['OPEN', 0, '#198'], ['MERGED', 0, '#198 merged'], ['CLOSED', 1, '#198 closed']] as const) {
    run(db, "UPDATE prs SET state = ?, draft = ? WHERE task_id = 'one.1'", state, draft);
    assert.equal(ref().ref, word);
  }
  run(db, "DELETE FROM prs WHERE task_id = 'one.1'");
  run(db, 'DELETE FROM questions WHERE id = ?', q1);
  assert.equal(buildBoard(c).tasks.find((t) => t.id === 'one.1')!.pr, null);
});

test('an attention item is about the session its producer names; else the task\'s author or worker; a dialog opened on it always has a line', () => {
  const it = (task: string, key: string, participant?: string | null) => ({ key, kind: key.split(':')[0]!, initiative: 'x', task, text: '', action: '', at: null, ...(participant === undefined ? {} : { participant }) });
  assert.equal(itemParticipant(c, it('one.1', 'converged:one.1:3')), 'one.1.author', 'the task as a whole: its author, who acts next');
  assert.equal(itemParticipant(c, it('one.1', 'relay:one.1:submission:1', 'one.1.reviewer')), 'one.1.reviewer', 'a relay names the session whose turn it is');
  assert.equal(itemParticipant(c, it('one.1', 'advisor-waiting:C9', null)), null, 'work no session has taken up');
  assert.equal(itemParticipant(c, it('two.1', 'ready:two.1')), 'two.1.worker', 'a solo task: its worker');
  assert.equal(itemParticipant(c, it('-', 'watcher:never')), undefined);

  // The board: a reviewer's relay, advisor work given to a session and not yet, and a queued task with no roles planned.
  const old = new Date(Date.now() - 31 * 60_000).toISOString();
  // A stand-in for an advisor session: any participant other than the task's author shows the session is the one named.
  const given = run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status, advisor) VALUES ('acme', 'briefing:one.1', 'one.1', 'Why?', ?, 'waiting', 'one.1.reviewer')", old).lastId;
  const unassigned = run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'briefing:one.1', 'one.1', 'And?', ?, 'waiting')", old).lastId;
  task('two.2', 'two', 'feat/two-2', 'Second of two');
  try {
    const b = buildBoard(c, { client: 'acme' });
    const of = (key: string) => b.attention.find((i) => i.key === key)!;
    assert.match(of(`advisor-waiting:C${given}`).attach!.note, /^reviewer fake-reviewer's session has not started/, 'the advisor it was given to, not the author');
    assert.deepEqual(of(`advisor-waiting:C${unassigned}`).attach, { command: null, note: 'No session has taken this up yet, so there is nothing to attach to' });
    assert.deepEqual(of('ready:two.2').attach, { command: null, note: 'two.2 has no session yet, so there is nothing to attach to; to give it one: callboard plan two.2, then callboard start two.2' });
    // Every item of a task carries a line; an item of no task, none.
    for (const i of b.attention) assert.equal(i.attach === null, i.task === '-' && i.participant == null, i.key);
  } finally {
    run(db, 'DELETE FROM advisor_consults WHERE id IN (?, ?)', given, unassigned);
    run(db, "DELETE FROM events WHERE task_id = 'two.2'");
    run(db, "DELETE FROM tasks WHERE id = 'two.2'");
  }
});

test("the board names every task in view, and an attention dialog's attach line is the live session's command or why there is none", () => {
  run(db, "UPDATE tasks SET name = 'one first' WHERE id = 'one.1'");
  const launch = run(db, "INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES ('one.1.author', 'confirmed', 'cbxx-one-1-author-L1', ?)", now()).lastId;
  const ref = 'cbxx-one-1-author-L1';
  try {
    live.set(ref, { launchId: launch, alive: true });
    const b = buildBoard(c, { client: 'acme' });
    assert.equal(b.tasks.find((t) => t.id === 'one.1')!.name, 'one first');
    assert.equal(b.tasks.find((t) => t.id === 'two.1')!.name, 'First of two', 'no name: the title, short enough to show whole');
    // Closed tasks too, for agents and usage; never another workspace's.
    assert.equal(b.names['one.2'], 'Old work');
    assert.equal(b.names['hush.1'], undefined);
    const qn = b.attention.find((i) => i.kind === 'decision')!;
    assert.equal(qn.name, 'one first');
    assert.deepEqual(qn.question!.attach, { command: `tmux attach -t '=${ref}'`, note: "author fake-author's session" });
    // The row still says running, but the session went away, its harness exited, or its name now carries another launch: no command.
    live.delete(ref);
    assert.deepEqual(attachOf(c, 'one.1.author', 'author'), { command: null, note: `author fake-author's session is gone (tmux has no session ${ref}), so there is nothing to attach to; once Callboard records that on its next pass: callboard retry one.1.author` });
    live.set(ref, { launchId: launch, alive: false });
    assert.match(attachOf(c, 'one.1.author', 'author').note, /^author fake-author's harness exited with status 1, so there is nothing to attach to;/);
    live.set(ref, { launchId: launch + 1, alive: true });
    assert.deepEqual(attachOf(c, 'one.1.author', 'author'), { command: null, note: `tmux session ${ref} now carries launch L${launch + 1}, not author fake-author's L${launch}, so attaching would reach another session` });
    live.set(ref, { launchId: null, alive: true });
    assert.equal(attachOf(c, 'one.1.author', 'author').command, null);
  } finally {
    live.delete(ref);
    run(db, 'DELETE FROM launches WHERE id = ?', launch);
    run(db, "UPDATE tasks SET name = '' WHERE id = 'one.1'");
  }
  assert.deepEqual(attachOf(c, 'one.2.author', 'author'), { command: null, note: "author fake-author's session has ended (ended), so there is nothing to attach to; one.2 is closed (abandoned)" });
  assert.deepEqual(attachOf(c, 'two.1.worker', 'worker'), { command: null, note: "worker fake-worker's session has not started, so there is nothing to attach to yet; to start it: callboard start two.1" });
  run(db, "UPDATE participants SET status = 'ended' WHERE id = 'two.1.worker'");
  try {
    assert.match(attachOf(c, 'two.1.worker', 'worker').note, /has ended \(ended\), so there is nothing to attach to; to start it again: callboard retry two\.1\.worker$/);
  } finally {
    run(db, "UPDATE participants SET status = 'planned' WHERE id = 'two.1.worker'");
  }
  assert.equal(attachOf(c, null, 'the asker').command, null);
});

test('attention groups its items by what they ask of you, the same in the console and the CLI: a heading with its count, numbered across', () => {
  // A PR body to approve, asked after one.1's plain question; a signal refused; a submission off its branch.
  const pr = run(db, "INSERT INTO questions (task_id, raised_by, text, status, kind, created_at) VALUES ('one.1', 'one.1.author', 'PR body ready', 'open', 'pr-body', ?)", now()).lastId;
  const sub = run(db, `INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at, warning)
                       VALUES ('one.1', 'def5678', 'def5678def5678def5678def5678def5678def5', '[]', 0, ?, 'def5678 is not on feat/one')`, now()).lastId;
  try {
    const b = buildBoard(c);
    const sections = Object.fromEntries(b.attention.map((i) => [i.key, i.section]));
    assert.equal(sections[`decision:Q${pr}`], 'pr-body');
    assert.equal(sections['decision:Q1'], 'question');
    assert.equal(sections[`submission-warning:S${sub}`], 'wrong');
    const text = attentionText(c, 'acme');
    // Headings in the sections' order, only those with items; items numbered across them.
    // (two.1's no-go report, from the test above, is finished work to read.)
    assert.deepEqual(text.split('\n').filter((l) => /^[A-Z][^[]* \(\d+\)$/.test(l)), ['PR bodies to approve (1)', 'Questions for you (1)', 'Finished work to read (1)', 'Something looks wrong (1)']);
    assert.match(text, new RegExp(`^PR bodies to approve \\(1\\)\\n1\\. \\[decision\\] Initiative one · one\\.1[^\\n]*\\n {3}Q${pr} from [^\\n]*\\n\\n {3}PR body ready`));
    assert.match(text, /\n\nQuestions for you \(1\)\n2\. \[decision\] Initiative one · one\.1[^\n]*\n {3}Q1 from [^\n]*\n\n {3}Per request or per operation\?/);
    assert.match(text, /\n\nFinished work to read \(1\)\n3\. \[no-go\] Initiative two · two\.1/);
    assert.match(text, /\n\nSomething looks wrong \(1\)\n4\. \[submission-warning\] Initiative one · one\.1/);
  } finally {
    run(db, 'DELETE FROM questions WHERE id = ?', pr);
    run(db, 'DELETE FROM submissions WHERE id = ?', sub);
  }
});
