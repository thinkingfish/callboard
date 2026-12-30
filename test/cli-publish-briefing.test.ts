// The advisor's briefing on the PR Callboard opens, with no session: the task
// converges seeded (seededConverged), with fake gh and a bare origin, and a
// written briefing on the converged round. Once the developer approves the
// body, Callboard opens the PR and posts the briefing as a comment, whole
// (one stored in the old structure without its input for the body), behind the same
// private-name check as the body. A briefing written for the developer alone
// (before briefings were posted), or a PR whose body was approved before,
// gets no comment. A comment GitHub took though gh failed is found by its
// marker, not posted again; a failed post is tried again after 5 minutes, 30
// minutes, and 2 hours, then held until callboard pr retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { briefing } from './briefing-fixtures.ts';
import { advance, basicInitiative, clockNow, fakeGh, rows, savedHome, seededConverged, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

/** A briefing stored in the old structure, before the PR body was the author's own: it posts without its input for the body. */
const BRIEFING = [
  '## Why it exists', 'The developer asked for it.', '',
  '## The key insight', 'One idea.', '',
  '## What changed, as behavior', 'It does the thing now.', '',
  '## Judgment calls', 'None.', '',
  '## Correctness assurance', 'Tested.', '',
  '## Risks and what to watch', 'Little.', '',
  "## Questions the advisor couldn't settle", 'None.', '',
  '## What collaborators need to know', 'SUGGESTED-BODY-OPENING',
].join('\n');

/** demo.1 converged at round 1 with its PR-body question open, a briefing written on that round, and fake gh. */
async function briefed(e: Env): Promise<{ task: string; gh: FakeGh; qn: number; s: Seeded }> {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  const commit = e.git('rev-parse', 'feat/demo');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(`INSERT INTO briefings (task_id, round, commit_sha, client, status, text, created_at, written_at, depth, audience)
    VALUES (?, 1, ?, 'acme', 'written', ?, '2026-12-01T09:00:00.000Z', '2026-12-01T09:30:00.000Z', 'normal', 'pr')
    ON CONFLICT (task_id, round) DO UPDATE SET status = 'written', reason = NULL, text = excluded.text, written_at = excluded.written_at, depth = excluded.depth, audience = excluded.audience`)
    .run(task, commit, BRIEFING);
  db.close();
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body' AND status = 'open'").length === 1);
  const qn = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0]!.id;
  return { task, gh, qn, s };
}

/** Makes the briefing on round 1 another: its text, its depth, or whom it was written for. */
function rewrite(e: Env, o: { audience?: null; text?: string; depth?: string }): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [k, v] of Object.entries(o)) db.prepare(`UPDATE briefings SET ${k} = ? WHERE round = 1`).run(v);
  db.close();
}

/**
 * The tests, each with the state it starts from: demo.1's PR-body question
 * open (asked), or its body approved, the PR open, and the briefing posted
 * on it (posted). One test at the end makes both once and puts the state
 * back before each (savedHome), as reaching it is most of what each would do.
 */
type State = 'asked' | 'posted';
type Briefed = { e: Env } & Awaited<ReturnType<typeof briefed>>;
const tests: { state: State; name: string; fn: (w: Briefed) => void | Promise<void> }[] = [];
function from(state: State, name: string, fn: (w: Briefed) => void | Promise<void>): void {
  tests.push({ state, name, fn });
}

/** Approves the body and waits for the PR Callboard opens. */
async function approve(e: Env, qn: number): Promise<void> {
  e.cb('answer', `Q${qn}`, '--approve');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1);
}

const posts = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr comment')).length;
const briefingRow = (e: Env, task: string) => rows<{ posted_url: string | null; post_error: string | null; post_attempts: number }>(e,
  'SELECT posted_url, post_error, post_attempts FROM briefings WHERE task_id = ?', task)[0]!;

from('posted', 'a PR Callboard opens carries the briefing as a comment, without the section written for the body, once', async ({ e, task, gh }) => {
  const [c] = gh.comments(7);
  assert.match(c!.body, /^<!-- callboard briefing B1 -->\n/);
  assert.match(c!.body, /## Why it exists\nThe developer asked for it\./);
  assert.match(c!.body, /## Questions the advisor couldn't settle/);
  assert.doesNotMatch(c!.body, /What collaborators need to know|SUGGESTED-BODY-OPENING/, 'the input for the body stays out');
  assert.equal(briefingRow(e, task).posted_url, c!.url);
  assert.match(e.cb('briefing', 'show', task), new RegExp(`posted on PR #7: ${c!.url.replace(/[#/.]/g, '\\$&')}`));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(gh.comments(7).length, 1, 'posted once');
});

from('asked', 'a briefing in the new structure, written at short depth, posts whole with its validation addendum; briefing show leaves the addendum out, and --full shows it', async ({ e, task, gh, qn }) => {
  rewrite(e, { text: briefing(), depth: 'short' });
  const shown = e.cb('briefing', 'show', task);
  assert.doesNotMatch(shown, /VALIDATION-NEW/);
  assert.match(shown, /## Addendum: validation \(optional\)\nLeft out at short depth: `callboard briefing show demo\.1 --full` shows it, and the copy on the PR keeps it\./);
  assert.match(e.cb('briefing', 'show', task, '--full'), /## Addendum: validation \(optional\)\nVALIDATION-NEW: tested at abc123\./);
  await approve(e, qn);
  await e.tickUntil('the briefing posted', () => gh.comments(7).length === 1);
  const [c] = gh.comments(7);
  assert.match(c!.body, /at short depth, and posted by Callboard\./);
  assert.match(c!.body, /## TL;DR\nTLDR-NEW[\s\S]*## Action Items\n\*\*Review judgment calls\*\*[\s\S]*## Addendum: validation \(optional\)\nVALIDATION-NEW: tested at abc123\.\n$/);
});

from('asked', 'a briefing that holds a name marked private is not posted, and the developer is told where, never what', async ({ e, task, gh, qn }) => {
  e.cb('pref', 'set', 'privacy.names', 'Atlantis');
  rewrite(e, { text: BRIEFING.replace('One idea.', 'One idea, from Atlantis.') });
  await approve(e, qn);
  await e.tickUntil('the post refused', () => briefingRow(e, task).post_error !== null);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(posts(gh), 0, 'nothing went to gh');
  const shown = e.cb('briefing', 'show', task).split('\n')[0]!;
  assert.match(shown, /not posted on PR #7: it holds a name marked private \(not shown here\), at the briefing:5/);
  assert.doesNotMatch(e.cb('status', task), /Atlantis/);
});

from('asked', 'a briefing written for the developer alone, or one on a PR whose body was approved before briefings were posted, gets no comment', async ({ e, task, gh, qn }) => {
  rewrite(e, { audience: null });
  await approve(e, qn);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0);
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: it was written for you alone, before Callboard posted briefings on PRs/);

  // Written for the PR, but its body was approved before Callboard posted briefings: that approval did not say so.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE briefings SET audience = 'pr' WHERE task_id = ?").run(task);
  db.prepare("UPDATE settings SET value = '2999-01-01T00:00:00.000Z' WHERE key = 'briefings_posted_since'").run();
  db.close();
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0);
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: you approved the PR body before Callboard posted briefings on PRs/);
});

from('asked', 'a comment GitHub took though gh failed is found by its marker and not posted again', async ({ e, task, gh, qn }) => {
  gh.failComment('HTTP 502: Bad Gateway', { after: true });
  await approve(e, qn);
  await e.tickUntil('the post failed', () => briefingRow(e, task).post_attempts === 1);
  assert.equal(gh.comments(7).length, 1, 'GitHub has it');
  gh.failComment(null);
  advance(e, 5 * 60_000);
  e.cb('tick');
  assert.equal(gh.comments(7).length, 1, 'not posted twice');
  assert.equal(briefingRow(e, task).posted_url, gh.comments(7)[0]!.url, 'recorded from the marker');
  assert.equal(posts(gh), 1);
});

from('asked', 'a failed post is tried again after 5 minutes, 30 minutes, and 2 hours, then held until callboard pr retry', async ({ e, task, gh, qn }) => {
  gh.failComment('HTTP 502: Bad Gateway');
  await approve(e, qn);
  await e.tickUntil('the first post failed', () => briefingRow(e, task).post_attempts === 1);
  e.cb('tick');
  assert.equal(posts(gh), 1, 'no attempt before its back-off');
  for (const [wait, n] of [[5, 2], [30, 3], [120, 4]] as const) {
    advance(e, (wait - 1) * 60_000);
    e.cb('tick');
    assert.equal(posts(gh), n - 1, `not before ${wait} minutes`);
    advance(e, 60_000);
    e.cb('tick');
    assert.equal(posts(gh), n, `tried again after ${wait} minutes`);
  }
  advance(e, 24 * 60 * 60_000);
  e.cb('tick');
  assert.equal(posts(gh), 4, 'held after the fourth failure');
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /not posted on PR #7 after 4 attempts: HTTP 502: Bad Gateway\. To try again: callboard pr retry demo\.1/);
  gh.failComment(null);
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(gh.comments(7).length, 1);
  assert.ok(briefingRow(e, task).posted_url);
});

from('asked', "a private name in the comment's own first lines, not the briefing, keeps it off the PR too", async ({ e, task, gh, qn }) => {
  // The comment's header says the depth the advisor wrote at; the briefing's text never says "normal".
  e.cb('pref', 'set', 'privacy.names', 'normal');
  await approve(e, qn);
  await e.tickUntil('the post refused or made', () => briefingRow(e, task).post_error !== null || gh.comments(7).length > 0);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(posts(gh), 0, 'nothing went to gh');
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /not posted on PR #7: it holds a name marked private \(not shown here\), at the comment's header:2/);
});

from('asked', 'a PR that merges before the watcher next polls it still carries the briefing', async ({ e, gh, qn }) => {
  await approve(e, qn);
  // Merged on GitHub at once: the next poll is the first that sees it, as MERGED.
  gh.pr(7, { state: 'MERGED', head: e.git('rev-parse', 'feat/demo'), mergeCommit: 'a5'.repeat(20) });
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(gh.comments(7).length, 1);
});

from('asked', "the terminal's PR-body question says that approving it posts the briefing on the PR, whatever the author's question says", async ({ e, task }) => {
  const shown = e.cb('attention');
  assert.match(shown, new RegExp(`Approving it also posts the advisor's briefing as a comment on the PR, where anyone who can read the repository sees it: callboard briefing show ${task.replace('.', '\\.')}`));
});

from('asked', 'a briefing that stays here is not announced with the PR-body question', async ({ e }) => {
  rewrite(e, { audience: null });
  assert.doesNotMatch(e.cb('attention'), /Approving it also posts the advisor's briefing/);
});

/** A later round's briefing on the same commit, as a second convergence before the PR-body question leaves one. */
function laterRound(e: Env, task: string, status: 'written' | 'failed'): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(`INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, text, created_at, written_at, depth, audience)
    VALUES (?, 2, ?, 'acme', ?, ?, ?, '2026-12-01T10:00:00.000Z', ?, 'normal', 'pr')`)
    .run(task, e.git('rev-parse', 'feat/demo'), status, status === 'failed' ? 'the advisor could not start' : null, status === 'written' ? BRIEFING.replace('One idea.', 'The second idea.') : null, status === 'written' ? '2026-12-01T10:30:00.000Z' : null);
  db.close();
}

from('asked', "only the briefing the approval shows is posted: a written round followed by a failed one posts nothing, and is not announced", async ({ e, task, gh, qn }) => {
  laterRound(e, task, 'failed');
  assert.doesNotMatch(e.cb('attention'), /Approving it also posts the advisor's briefing/);
  await approve(e, qn);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0, 'round 1, which the approval did not show, stays here');
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /demo\.1 +1 .* +kept here/);
});

from('asked', 'of two written rounds, the later one, which the approval shows, is posted, and the earlier stays here', async ({ e, task, gh, qn }) => {
  laterRound(e, task, 'written');
  assert.match(e.cb('attention'), /Approving it also posts the advisor's briefing/);
  await approve(e, qn);
  await e.tickUntil('a briefing posted', () => gh.comments(7).length >= 1);
  for (let i = 0; i < 2; i++) e.cb('tick');
  const later = rows<{ id: number }>(e, 'SELECT id FROM briefings WHERE task_id = ? AND round = 2', task)[0]!.id;
  assert.deepEqual(gh.comments(7).map((c) => c.body.split('\n', 1)[0]), [`<!-- callboard briefing B${later} -->`], 'the later round only');
  assert.match(gh.comments(7)[0]!.body, /The second idea\./);
});

/** A catch-up after the PR opened: one docs commit submitted and converged, its briefing written, and the commit pushed to the PR; returns the briefing's marker. */
async function catchUp(e: Env, s: Seeded, gh: FakeGh, n: number): Promise<string> {
  const commit = s.commit('docs/journal.md', `closed, ${n}\n`, `Close the journal entry, ${n}`);
  s.submit();
  s.review('converged');
  await e.tickUntil('the catch-up pushed', () => e.git('ls-remote', gh.remote, `refs/heads/${s.branch}`).startsWith(commit));
  gh.pr(7, { head: commit });
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  const round = Number(db.prepare('SELECT MAX(round) AS n FROM briefings WHERE task_id = ? AND commit_sha = ?').get(s.task, commit)?.['n'] ?? 0);
  assert.ok(round > 1, 'Callboard made a briefing row for the converged catch-up');
  db.prepare("UPDATE briefings SET status = 'written', reason = NULL, text = ?, written_at = ?, depth = 'short', audience = 'pr' WHERE task_id = ? AND round = ?")
    .run(BRIEFING.replace('One idea.', `Follow-up ${n}: nothing new.`), at, s.task, round);
  const id = Number(db.prepare('SELECT id FROM briefings WHERE task_id = ? AND round = ?').get(s.task, round)!['id']);
  db.close();
  for (let i = 0; i < 3; i++) e.cb('tick');
  return `<!-- callboard briefing B${id} -->`;
}

const markers = (gh: FakeGh) => gh.comments(7).map((c) => c.body.split('\n', 1)[0]);

from('posted', 'rounds that converge after the PR opened add no comment: the PR keeps the one briefing its approval showed', async ({ e, task, gh, s }) => {
  await catchUp(e, s, gh, 1);
  await catchUp(e, s, gh, 2);
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'one comment after two catch-ups');
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: it came after you approved the PR body, and only the briefing that approval showed is posted/);
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /demo\.1 +1 .* +posted /);
});

from('asked', 'a briefing whose post failed is still the one posted once a later round converged', async ({ e, gh, qn, s, task }) => {
  gh.failComment('HTTP 502: Bad Gateway');
  await approve(e, qn);
  await e.tickUntil('the post failed', () => rows(e, 'SELECT 1 FROM briefings WHERE task_id = ? AND post_attempts = 1', task).length === 1);
  await catchUp(e, s, gh, 1);
  gh.failComment(null);
  advance(e, 5 * 60_000);
  e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->']);
});

from('posted', 'a newer body asked for after a catch-up says its approval posts the latest briefing, and only the approval posts it', async ({ e, gh, s }) => {
  const later = await catchUp(e, s, gh, 1);
  const again = s.askPrBody();
  assert.match(e.cb('attention'), /Approving it also posts the advisor's briefing/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'nothing more before the approval');
  e.cb('answer', `Q${again.id}`, '--approve');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->', later]);
});

from('posted', "an approval the advisor's clean check sends later posts no briefing that came while it checked", async ({ e, gh, s, task }) => {
  // A newer body, which the developer edits and approves while B1 is the latest briefing: the advisor checks it first.
  const again = s.askPrBody();
  assert.doesNotMatch(e.cb('attention'), /Approving it also posts/, 'the approval announces no comment');
  const body = join(e.dir, 'body.md');
  writeFileSync(body, '## Summary\n\nThe change, in my words.\n');
  e.cb('pref', 'set', 'advisor', 'on');
  assert.match(e.cb('answer', `Q${again.id}`, '--approve', '--body', body), /the advisor checks your body before it goes to the author \(K1\)/);
  e.cb('pref', 'set', 'advisor', 'off');
  // A catch-up converges and is briefed while the check runs.
  await catchUp(e, s, gh, 1);
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'nothing more while the check runs');
  // The check is given to an advisor session, which finds nothing, so the approval goes by itself.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  db.prepare("INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)").run(at);
  db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', ?)").run(e.home, at);
  db.prepare("INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')").run(e.home);
  db.prepare("UPDATE advisor_checks SET status = 'waiting', advisor = 'advisor-acme.advisor' WHERE id = 1").run();
  db.close();
  const sent = e.cbRaw({ CALLBOARD_PARTICIPANT: 'advisor-acme.advisor' }, 'advisor', 'checked', 'K1', '--none');
  assert.equal(sent.status, 0, sent.out);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM advisor_checks WHERE id = 1 AND status = 'clean' AND decision = 'sent'").length, 1, 'the check found nothing and sent the approval');
  assert.equal(rows(e, 'SELECT 1 FROM questions WHERE id = ? AND approved_doc IS NOT NULL', again.id).length, 1, 'the approval went');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'the catch-up, which no approval announced, stays here');
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: it came after you approved the PR body/);
});

test('with a briefing written on the converged round', async (t) => {
  const e = setup(t);
  const w = await briefed(e);
  const asked = savedHome(t, e);
  await approve(e, w.qn);
  await e.tickUntil('the briefing posted', () => w.gh.comments(7).length === 1);
  const states = { asked, posted: savedHome(t, e) };
  for (const x of tests) {
    await t.test(x.name, async () => {
      states[x.state]();
      await x.fn({ e, ...w });
    });
  }
});
