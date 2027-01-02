// The advisor's briefing on the PR Callboard opens, with no session: the task
// converges seeded (seededConverged), with fake gh and a bare origin, and a
// written briefing on the converged round. Once the developer approves the
// body, naming that briefing (--briefing B<n>, as the console does for the one
// it shows), Callboard opens the PR and posts it as a comment, whole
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
import { briefing, shortBriefing } from '../briefing-fixtures.ts';
import { advance, basicInitiative, clockNow, fakeGh, rows, savedHome, seededConverged, setup, type Env, type FakeGh, type Seeded } from '../helpers.ts';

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

/** The open question offers its briefing as the row now reads: the comment it offers was kept when it opened. */
function offerAgain(e: Env): void {
  sql(e, "UPDATE questions SET offer_briefing = NULL, offer_text = NULL WHERE kind = 'pr-body' AND status = 'open'");
  e.cb('tick');
}

/** Makes the briefing on round 1 another, before the question offers it: its text, its depth, or whom it was written for. */
function rewrite(e: Env, o: { audience?: null; text?: string; depth?: string }): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [k, v] of Object.entries(o)) db.prepare(`UPDATE briefings SET ${k} = ? WHERE round = 1`).run(v);
  db.close();
  offerAgain(e);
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

/** Approves the body, naming a briefing or none, and waits for the PR Callboard opens. */
async function approve(e: Env, qn: number, names: string | null = 'B1'): Promise<string> {
  const out = e.cb('answer', `Q${qn}`, '--approve', ...(names ? ['--briefing', names] : []));
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1);
  return out;
}

/** Runs SQL on the home's database. */
function sql(e: Env, text: string, ...args: (string | number | null)[]): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(text).run(...args);
  db.close();
}

/** As if every approval so far, and the next ones, were made before approvals named a briefing. */
const legacy = (e: Env) => sql(e, "UPDATE settings SET value = '2999-01-01T00:00:00.000Z' WHERE key = 'approvals_name_briefings_since'");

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

from('posted', 'a name marked private once the PR is open is found in its title, body, and briefing comment, for the developer to see to, and nothing on GitHub changes', async ({ e, task, gh }) => {
  const set = (fields: Record<string, unknown>) => gh.set(7, fields);
  const { title, body, comments } = gh.view(7) as { title: string; body: string; comments: { body: string }[] };
  // Text only this PR has, as GitHub shows it; the names come later.
  set({ title: `${title} for Atlantis`, body: `${body}\n\nAsked for by Atlantis.` });
  const line = `${body}\n\n`.split('\n').length;
  const found = (...o: string[]) => /\[private-name\][^]*?(?=\n *\d+\. \[|\n\n|$)/.exec(e.cb('attention', ...o))?.[0] ?? '';
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(found(), '');
  const writes = () => gh.calls().filter((c) => /^pr (edit|comment|create|ready|merge|close)|-X/.test(c)).length;
  const before = writes();
  e.cb('pref', 'add', '--workspace', 'acme', 'privacy.names', 'atlantis, One idea');
  for (let i = 0; i < 2; i++) e.cb('tick');
  const at = comments.at(-1)!.body.split('\n').indexOf('One idea.') + 1;
  const item = found();
  assert.ok(item.includes(`PR #7 (https://github.com/acme/demo/pull/7) shows a name you marked private, in the PR title:1, the PR body:${line}, the comment with briefing B1:${at}`), item);
  assert.match(item, /gh pr edit 7 [^]*callboard private-name dismiss demo\.1 --pr/);
  assert.match(item, /Names found: atlantis, One idea/);
  assert.match(found('--workspace', 'acme'), /\[private-name\]/);
  for (const text of [found('--workspace', 'acme'), e.cb('status', task), e.cb('log', task)]) assert.doesNotMatch(text, /atlantis|One idea/i);
  assert.match(e.cb('log', task), /PR #7 shows a private name in 3 place\(s\)/);

  // It goes as the developer takes the names out there, place by place.
  set({ title, body, comments: comments.map((c) => ({ ...c, body: c.body.replace('One idea.', 'An idea of Atlantis.') })) });
  e.cb('tick');
  assert.ok(found().includes(`in the comment with briefing B1:${at};`), found());
  // What they said is fine there stays so wherever it moves to in the same text, and elsewhere it is asked about again.
  e.cb('private-name', 'dismiss', task, '--pr');
  assert.equal(found(), '');
  set({ comments: comments.map((c) => ({ ...c, body: c.body.replace('One idea.', '\nAn idea of Atlantis.') })) });
  e.cb('tick');
  assert.equal(found(), '');
  set({ title: `${title} for Atlantis` });
  e.cb('tick');
  assert.match(found(), /the PR title:1/);
  // A name taken off the list is private no longer.
  e.cb('pref', 'remove', '--workspace', 'acme', 'privacy.names', 'Atlantis');
  assert.equal(found(), '');
  assert.equal(writes(), before, 'nothing was written to GitHub');

  // A private repository may show it.
  e.cb('pref', 'add', '--workspace', 'acme', 'privacy.names', 'Atlantis');
  sql(e, "DELETE FROM settings WHERE key LIKE 'private_shown:%' OR key LIKE 'visibility:%'");
  gh.visibility('PRIVATE');
  e.cb('tick');
  assert.equal(found(), '');
});

from('posted', 'the item for an edited body keeps a name marked private since out of both texts it quotes', async ({ e, task, gh }) => {
  const item = (...o: string[]) => /\[pr-body-edited\][^]*?(?=\n *\d+\. \[|\n\n|$)/.exec(e.cb('attention', ...o))?.[0] ?? '';
  // The approved body has one of the names, GitHub's the other, and the PR's address a third.
  const { body } = gh.view(7) as { body: string };
  const approved = body.split('\n').find((l) => /[a-z]{4}/.test(l) && !l.startsWith('#'))!;
  const word = /[a-z]{4,}/i.exec(approved)![0];
  gh.set(7, { body: body.replace(approved, 'Asked for by ATLANTIS.') });
  await e.tickUntil('the edit seen', () => item() !== '');
  assert.ok(item().includes(`- ${approved}`) && item().includes('+ Asked for by ATLANTIS.'), item());
  e.cb('pref', 'add', '--workspace', 'acme', 'privacy.names', `Atlantis, ${word}, acme/demo`);
  for (const scope of [['--workspace', 'acme'], []]) {
    const [text, names] = item(...scope).split('   Names found: ');
    assert.match(text!, /\+ Asked for by <private>\./);
    assert.ok(text!.includes(`- ${approved.replaceAll(new RegExp(word, 'gi'), '<private>')}`), text);
    assert.doesNotMatch(text!, new RegExp(`atlantis|acme/demo|${word}`, 'i'));
    assert.equal(names?.split('\n')[0], scope.length ? undefined : `Atlantis, ${word}, acme/demo`);
  }
  assert.doesNotMatch(e.cb('status', task), /atlantis/i);
  // A name is hidden in whatever case it is found: in every script that has one, and where its lower case is longer or depends on what follows.
  for (const [name, shown] of [['\u{10400}cme', '\u{10428}cme'], ['\u0130stanbul', '\u0130stanbul'.toLowerCase()], ['\u039f\u0394\u039f\u03a3', '\u03bf\u03b4\u03bf\u03c3']] as const) {
    gh.set(7, { body: `\u0130 asked, for ${shown}.` });
    e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', name);
    await e.tickUntil('the other edit seen', () => item().includes(`Names found: ${name}`));
    assert.ok(item('--workspace', 'acme').includes('+ \u0130 asked, for <private>.'), item('--workspace', 'acme'));
  }
});

from('posted', 'a dismissal of what the PR shows leaves a held push held, and one of the commits leaves the PR\'s item; no scoped view shows a name in the PR\'s address', async ({ e, task, gh, s }) => {
  const pushed = e.git('rev-parse', 'feat/demo');
  e.cb('pref', 'add', 'privacy.names', 'One idea, Umbrella, acme/demo');
  // The address of the PR, and its body, hold one name; a new commit holds another.
  gh.set(7, { body: 'See acme/demo.' });
  s.commit('draft.md', 'for Umbrella\n');
  s.submit();
  s.review('converged');
  for (let i = 0; i < 2; i++) e.cb('tick');
  const items = (...o: string[]) => [...e.cb('attention', ...o).matchAll(/\[private-name\][^]*?(?=\n *\d+\. \[|\n\n|$)/g)].map((m) => m[0]);
  assert.equal(items().length, 2);
  assert.doesNotMatch(items('--workspace', 'acme').join('\n'), /acme\/demo|Umbrella|One idea/i);
  const dismissed = () => rows(e, 'SELECT 1 FROM private_checks WHERE dismissed_at IS NOT NULL').length;
  e.cb('private-name', 'dismiss', task, '--pr');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(items().length, 1);
  assert.match(items()[0]!, /draft\.md:1 in commit/);
  assert.equal(dismissed(), 0);
  assert.deepEqual(rows(e, "SELECT commit_sha FROM publishes WHERE step = 'push' AND commit_sha != ?", pushed), [], 'the new commit is not pushed');
  // The other way round.
  sql(e, "DELETE FROM settings WHERE key LIKE 'private_shown:%'");
  e.cb('tick');
  e.cb('private-name', 'dismiss', task);
  assert.equal(dismissed() > 0, true);
  assert.equal(items().length, 1);
  assert.match(items()[0]!, /PR #7/);
});

from('asked', 'a briefing written for the developer alone, or one on a PR whose body was approved before briefings were posted, gets no comment', async ({ e, task, gh, qn }) => {
  rewrite(e, { audience: null });
  assert.match(e.cbRaw({}, 'answer', `Q${qn}`, '--approve', '--briefing', 'B1').out, /--briefing B1: it was written for you alone, so it is not posted; leave the flag out/);
  legacy(e);
  await approve(e, qn, null);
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

from('asked', 'a post that cannot reach GitHub keeps trying, at most half an hour apart, and is in the one [github] item; it goes by itself, once', async ({ e, task, gh, qn }) => {
  gh.failComment('Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout');
  await approve(e, qn);
  await e.tickUntil('the first post failed', () => briefingRow(e, task).post_attempts === 1);
  for (const [wait, n] of [[1, 2], [2, 3], [4, 4], [8, 5], [16, 6], [30, 7], [30, 8]] as const) {
    advance(e, wait * 60_000 + 1000);
    e.cb('tick');
    assert.equal(posts(gh), n, `tried again after ${wait} minutes`);
  }
  assert.match(e.cb('attention'), /\[github\][^\n]*\n[^\n]*demo\.1, PR #7: post briefing B1 on it/);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'briefing-post-failed'").length, 1, 'logged once');
  // GitHub took the last one, and the connection broke before it said so.
  gh.failComment('Post "https://api.github.com/graphql": unexpected EOF', { after: true });
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(gh.comments(7).length, 1);
  gh.failComment(null);
  advance(e, 31 * 60_000);
  e.cb('tick');
  assert.equal(gh.comments(7).length, 1, 'found by its marker');
  assert.ok(briefingRow(e, task).posted_url);
  assert.doesNotMatch(e.cb('attention'), /\[github\]/);
});

from('asked', 'what an outage cost a post leaves its tries after a refusal whole', async ({ e, task, gh, qn }) => {
  gh.failComment('error connecting to api.github.com');
  await approve(e, qn);
  await e.tickUntil('the first post failed', () => briefingRow(e, task).post_attempts === 1);
  for (let i = 0; i < 5; i++) {
    advance(e, 31 * 60_000);
    e.cb('tick');
  }
  gh.failComment('HTTP 502: Bad Gateway');
  advance(e, 31 * 60_000);
  e.cb('tick');
  assert.equal(briefingRow(e, task).post_attempts, 1);
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /not posted on PR #7 yet: HTTP 502: Bad Gateway; Callboard tries again at/);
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

from('asked', "the terminal's PR-body question gives the approval that posts the briefing on the PR, and says who sees it there", async ({ e, task }) => {
  const shown = e.cb('attention');
  assert.match(shown, /Approving with --briefing B1 also posts that briefing as a comment on the PR, where anyone who can read the repository sees it; without it, it stays here\./);
  assert.match(shown, /callboard answer Q\d+ --approve --briefing B1 --commit [0-9a-f]{10} \[--body <your edited copy>\]/);
  assert.match(shown, new RegExp(`Read it: callboard briefing show ${task.replace('.', '\\.')}\\.`));
});

from('asked', 'a briefing that stays here is not announced with the PR-body question', async ({ e }) => {
  rewrite(e, { audience: null });
  assert.doesNotMatch(e.cb('attention'), /--briefing B/);
});

/** A later round's briefing on the same commit, as a second convergence before the PR-body question leaves one. */
function laterRound(e: Env, task: string, status: 'written' | 'failed'): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(`INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, text, created_at, written_at, depth, audience)
    VALUES (?, 2, ?, 'acme', ?, ?, ?, '2026-12-01T10:00:00.000Z', ?, 'normal', 'pr')`)
    .run(task, e.git('rev-parse', 'feat/demo'), status, status === 'failed' ? 'the advisor could not start' : null, status === 'written' ? BRIEFING.replace('One idea.', 'The second idea.') : null, status === 'written' ? '2026-12-01T10:30:00.000Z' : null);
  db.close();
  offerAgain(e);
}

from('asked', "only the briefing the approval shows is posted: a written round followed by a failed one is not offered", async ({ e, task, gh, qn }) => {
  laterRound(e, task, 'failed');
  assert.doesNotMatch(e.cb('attention'), /--briefing B/);
  await approve(e, qn, null);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0, 'round 1, which the approval did not show, stays here');
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /demo\.1 +1 .* +kept here/);
});

from('asked', 'of two written rounds, the later one, which the approval shows, is posted, and the earlier stays here', async ({ e, task, gh, qn }) => {
  laterRound(e, task, 'written');
  const later = rows<{ id: number }>(e, 'SELECT id FROM briefings WHERE task_id = ? AND round = 2', task)[0]!.id;
  assert.match(e.cb('attention'), new RegExp(`--approve --briefing B${later} `));
  await approve(e, qn, `B${later}`);
  await e.tickUntil('a briefing posted', () => gh.comments(7).length >= 1);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(gh.comments(7).map((c) => c.body.split('\n', 1)[0]), [`<!-- callboard briefing B${later} -->`], 'the later round only');
  assert.match(gh.comments(7)[0]!.body, /The second idea\./);
});

/** A catch-up after the PR opened: one docs commit submitted and converged, the briefing the developer asks for on it written, and the commit pushed to the PR; returns the briefing's marker. */
async function catchUp(e: Env, s: Seeded, gh: FakeGh, n: number): Promise<string> {
  const commit = s.commit('docs/journal.md', `closed, ${n}\n`, `Close the journal entry, ${n}`);
  s.submit();
  s.review('converged');
  await e.tickUntil('the catch-up pushed', () => e.git('ls-remote', gh.remote, `refs/heads/${s.branch}`).startsWith(commit));
  gh.pr(7, { head: commit });
  e.cb('briefing', 'ask', s.task);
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
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: you approved the PR's text with another briefing, B1/);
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

from('posted', 'a newer body asked for after a catch-up offers the latest briefing, and only an approval that names it posts it', async ({ e, gh, s }) => {
  const later = await catchUp(e, s, gh, 1);
  const again = s.askPrBody();
  assert.match(e.cb('attention'), /--briefing B/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'nothing more before the approval');
  e.cb('answer', `Q${again.id}`, '--approve', '--briefing', /B\d+/.exec(later)![0]);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->', later]);
});

from('posted', "an approval the advisor's clean check sends later posts no briefing that came while it checked", async ({ e, gh, s, task }) => {
  // A newer body, which the developer edits and approves while B1 is the latest briefing: the advisor checks it first.
  const again = s.askPrBody();
  assert.doesNotMatch(e.cb('attention'), /--briefing B/, 'the approval announces no comment');
  const body = join(e.dir, 'body.md');
  writeFileSync(body, '## TL;DR\n\nThe change, in my words.\n');
  e.cb('pref', 'set', 'advisor', 'on');
  assert.match(e.cb('answer', `Q${again.id}`, '--approve', '--body', body), /the advisor checks your body before it goes to the author \(K\d+\)/);
  const k = rows<{ id: number }>(e, "SELECT id FROM advisor_checks WHERE purpose = 'edit'")[0]!.id;
  // The same commit is briefed again while the check runs: a newer one would end the approval.
  e.cb('pref', 'set', 'advisor', 'off');
  const later = new DatabaseSync(join(e.home, 'callboard.db'));
  later.prepare(`INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at, written_at, text, depth, audience)
    SELECT task_id, round + 1, commit_sha, client, 'written', ?, ?, text, 'short', 'pr' FROM briefings WHERE id = 1`).run(...Array(2).fill(new Date(clockNow(e)).toISOString()));
  later.close();
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'nothing more while the check runs');
  // The check is given to an advisor session, which finds nothing, so the approval goes by itself.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  db.prepare("INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)").run(at);
  db.prepare("INSERT OR IGNORE INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', ?)").run(e.home, at);
  db.prepare("INSERT OR IGNORE INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')").run(e.home);
  db.prepare("UPDATE advisor_checks SET status = 'waiting', advisor = 'advisor-acme.advisor' WHERE id = ?").run(k);
  db.close();
  const sent = e.cbRaw({ CALLBOARD_PARTICIPANT: 'advisor-acme.advisor' }, 'advisor', 'checked', `K${k}`, '--none');
  assert.equal(sent.status, 0, sent.out);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM advisor_checks WHERE id = ? AND status = 'clean' AND decision = 'sent'", k).length, 1, 'the check found nothing and sent the approval');
  assert.equal(rows(e, 'SELECT 1 FROM questions WHERE id = ? AND approved_doc IS NOT NULL', again.id).length, 1, 'the approval went');
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->'], 'the later one, which no approval announced, stays here');
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: you approved the PR's text with another briefing, B1/);
});

from('asked', "an approval that names no briefing posts none, and says which one stays here: a form opened while it was on its way showed nothing of it", async ({ e, task, gh, qn }) => {
  assert.match(await approve(e, qn, null), /the advisor's briefing B1 stays here, off the PR: this approval did not name it \(--briefing B1\)/);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0);
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: you approved the PR's text without it/);
});

from('asked', 'an approval from before they named a briefing posts the one it showed, by its time; one that came after it stays here', async ({ e, gh, qn, task }) => {
  legacy(e);
  await approve(e, qn, null);
  await e.tickUntil('the briefing posted', () => gh.comments(7).length === 1);
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->']);
  sql(e, "INSERT INTO briefings (task_id, round, commit_sha, client, status, text, created_at, written_at, audience) VALUES (?, 2, ?, 'acme', 'written', 'x', '2998-01-01T00:00:00.000Z', '2998-01-01T00:00:00.000Z', 'pr')", task, e.git('rev-parse', 'feat/demo'));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(gh.comments(7).length, 1);
  assert.match(e.cb('briefing', 'show', task).split('\n')[0]!, /kept here: it came after you approved the PR body/);
});

from('asked', 'the same approval, made a moment after approvals named a briefing, posts none', async ({ e, gh, qn }) => {
  sql(e, "UPDATE settings SET value = ? WHERE key = 'approvals_name_briefings_since'", new Date(clockNow(e) - 1000).toISOString());
  await approve(e, qn, null);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0);
});

from('asked', "an edited body keeps the briefing its approval named with the advisor's check, and the approval that check sends posts it", async ({ e, gh, qn }) => {
  const body = join(e.dir, 'body.md');
  writeFileSync(body, '## TL;DR\n\nThe change, in my words.\n');
  e.cb('pref', 'set', 'advisor', 'on');
  e.cb('answer', `Q${qn}`, '--approve', '--body', body, '--briefing', 'B1');
  const [k] = rows<{ id: number; briefing_id: number }>(e, "SELECT id, briefing_id FROM advisor_checks WHERE purpose = 'edit'");
  assert.equal(k?.briefing_id, 1);
  const at = new Date(clockNow(e)).toISOString();
  sql(e, "INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", at);
  sql(e, "INSERT OR IGNORE INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', ?)", e.home, at);
  sql(e, "INSERT OR IGNORE INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')", e.home);
  sql(e, "UPDATE advisor_checks SET status = 'waiting', advisor = 'advisor-acme.advisor' WHERE id = ?", k!.id);
  assert.equal(e.cbRaw({ CALLBOARD_PARTICIPANT: 'advisor-acme.advisor' }, 'advisor', 'checked', `K${k!.id}`, '--none').status, 0);
  e.cb('pref', 'set', 'advisor', 'off');
  await e.tickUntil('the briefing posted', () => gh.comments(7).length === 1);
  assert.deepEqual(markers(gh), ['<!-- callboard briefing B1 -->']);
});

from('asked', 'a briefing with nothing to add is not offered, cannot be named, and is not posted', async ({ e, task, gh, qn }) => {
  sql(e, "UPDATE briefings SET text = 'The advisor has nothing to add.', disagrees = 0, bigger = 0, words = 0 WHERE round = 1");
  offerAgain(e);
  assert.doesNotMatch(e.cb('attention'), /--briefing B/);
  assert.match(e.cbRaw({}, 'answer', `Q${qn}`, '--approve', '--briefing', 'B1').out, /--briefing B1: it has nothing to add, so it is not posted/);
  assert.match(e.cbRaw({}, 'answer', `Q${qn}`, '--approve', '--briefing', 'B9').out, new RegExp(`--briefing B9 names no briefing on ${task}`));
  assert.doesNotMatch(await approve(e, qn, null), /stays here/);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(posts(gh), 0);
});

from('asked', 'a short briefing posts whole, under a header that names no depth', async ({ e, gh, qn }) => {
  const text = shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`' });
  sql(e, 'UPDATE briefings SET text = ?, depth = NULL, disagrees = 1, bigger = 0, words = 9 WHERE round = 1', text);
  offerAgain(e);
  await approve(e, qn);
  await e.tickUntil('the briefing posted', () => gh.comments(7).length === 1);
  assert.match(gh.comments(7)[0]!.body, /written for the developer by the advisor, and posted by Callboard\.\n\n## Where I disagree\n- Three tries is too few/);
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
