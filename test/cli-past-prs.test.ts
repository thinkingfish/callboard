// Names marked private later, against the PRs whose text no poll reads any
// more: pref add and pref set read those once, within limits, and say where a
// name shows and which they could not read. No session, and a fake gh.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, fakeGh, setup, type Env, type FakeGh } from './helpers.ts';
import { exec } from './stack.ts';

const ADD = ['pref', 'add', '--workspace', 'acme', 'privacy.names'];
const reads = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('api graphql')).length;
const url = (n: number, repo = 'acme/demo') => `https://github.com/${repo}/pull/${n}`;

/** Workspace acme with its task demo.1, and workspace initech with theirs.1. */
function home(t: TestContext): { e: Env; gh: FakeGh } {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'initech', '--fake', e.dir);
  e.cb('initiative', 'add', 'theirs', '--workspace', 'initech', '--name', 'Theirs', '--goal', 'A goal', '--repo', e.repo);
  e.cb('task', 'add', 'theirs', '--repo', e.repo, '--branch', 'feat/theirs', '--title', 'Theirs', '--brief', 'Write.');
  return { e, gh: fakeGh(e) };
}

/** Another task of an initiative, with PR n in a state, and the task closed or not. */
function past(e: Env, n: number, o: { state?: string; closed?: boolean; repo?: string; like?: string } = {}): string {
  const { state = 'MERGED', closed = true, repo = 'acme/demo', like = 'demo' } = o;
  const id = `${like}.${n}`;
  exec(e, `INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at, closed_at)
    SELECT '${id}', initiative_id, repo, 'feat/${n}', base, title, created_at, ${closed ? "'2026-12-02T00:00:00.000Z'" : 'NULL'} FROM tasks WHERE id = '${like}.1';
    INSERT INTO prs (task_id, url, repo, number, recorded_at, state) VALUES ('${id}', '${url(n, repo)}', '${repo}', ${n}, '${new Date(Date.parse('2026-12-01T00:00:00.000Z') + n * 1000).toISOString()}', '${state}')`);
  return id;
}
/** What GitHub shows of PR n. */
function text(gh: FakeGh, n: number, body: string, more: { title?: string; state?: 'OPEN'; comments?: { body: string }[] } = {}): void {
  gh.pr(n, { head: '0'.repeat(40), state: more.state ?? 'MERGED', body });
  gh.set(n, { title: `Change ${n}`, ...more });
}

test('a name added is looked for once in the PRs that no poll reads: merged, or of a closed task, in its workspace', (t) => {
  const { e, gh } = home(t);
  past(e, 10, { closed: false });
  text(gh, 10, 'One.\nAsked for by Umbrella.\n');
  past(e, 11);
  text(gh, 11, 'Fine.\n', { comments: [{ body: 'umbrella said so' }, { body: '<!-- callboard briefing B4 -->\nFor Umbrella.\n' }] });
  past(e, 12, { state: 'OPEN' });
  text(gh, 12, 'Fine.\n', { title: 'For UMBRELLA', state: 'OPEN' });
  past(e, 13);
  text(gh, 13, 'Fine.\n');
  past(e, 14, { like: 'theirs' });
  text(gh, 14, 'For Umbrella.\n');
  // A poll reads this one.
  past(e, 15, { state: 'OPEN', closed: false });
  text(gh, 15, 'For Umbrella.\n', { state: 'OPEN' });

  const out = e.cb(...ADD, 'Umbrella');
  assert.match(out, /1 name added/);
  assert.match(out, /4 PRs that Callboard no longer reads.*3 show/);
  assert.ok(out.includes(`PR #10 of demo.10 (${url(10)}), in the PR body:2\n`), out);
  assert.ok(out.includes(`PR #11 of demo.11 (${url(11)}), in the comment with briefing B4:2\n`), out);
  assert.ok(out.includes(`PR #12 of demo.12 (${url(12)}), in the PR title:1\n`), out);
  assert.doesNotMatch(out, /PR #1[345]|umbrella|not checked/i);
  assert.equal(reads(gh), 1, 'one question for all');
  // One of an open task is in attention too, and stays dismissed once the developer says so.
  assert.match(e.cb('attention'), /\[private-name\][^]*PR #10 /);
  e.cb('private-name', 'dismiss', 'demo.10', '--pr');
  // Asked again by adding it again; any other preference reads nothing, nor does taking a name off.
  assert.match(e.cb(...ADD, 'umbrella'), /was on it already[^]*3 show/);
  assert.doesNotMatch(e.cb('attention'), /\[private-name\]/);
  assert.equal(reads(gh), 2);
  e.cb('pref', 'remove', '--workspace', 'acme', 'privacy.names', 'Umbrella');
  e.cb('pref', 'set', '--workspace', 'acme', 'notes', 'Umbrella');
  assert.equal(reads(gh), 2);
  // pref set looks for the names that are new on the list; a global name is looked for everywhere.
  assert.match(e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Nowhere'), /4 PRs[^\n]*none shows/);
  e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Nowhere');
  assert.equal(reads(gh), 3, 'no name is new');
  assert.ok(e.cb('pref', 'add', 'privacy.names', 'Umbrella').includes(`PR #14 of theirs.14 (${url(14)})`));
});

test('what cannot be read of the old PRs is named, and keeps no other from being read nor the name from being set', (t) => {
  const { e, gh } = home(t);
  for (const n of [10, 11, 12, 13]) past(e, n);
  text(gh, 10, 'For Umbrella.\n');
  text(gh, 11, 'Fine.\n', { comments: Array.from({ length: 101 }, () => ({ body: 'x' })) });
  text(gh, 12, 'Fine.\n');
  // 13 is not on GitHub.
  const out = e.cb(...ADD, 'Umbrella');
  assert.match(out, /PR #10 of demo\.10/);
  assert.match(out, /Not checked[^]*PR #11 of demo\.11 [^\n]*more than 100 comments/);
  assert.match(out, /PR #13 of demo\.13 [^\n]*Could not resolve/);
  assert.doesNotMatch(out, /PR #12/);
  assert.match(out, /callboard pref add --workspace acme privacy\.names <name>/);
  // While GitHub cannot be reached, it is asked once.
  const before = reads(gh);
  gh.failGraphql('error connecting to api.github.com');
  const down = e.cb(...ADD, 'Atlantis');
  assert.match(down, /1 name added/);
  for (const n of [10, 11, 12, 13]) assert.match(down, new RegExp(`PR #${n} of demo\\.${n} [^\\n]*error connecting`));
  assert.equal(reads(gh), before + 1);
});

test('when GitHub goes away while a batch is asked again in halves, every PR of it and of the next is named', (t) => {
  const { e, gh } = home(t);
  // The newest first: 39 to 20, and then 19 and 18. One of the first half answers nothing, and one of the second is not on GitHub.
  for (let n = 18; n < 40; n++) {
    past(e, n);
    if (n !== 22) text(gh, n, 'For Umbrella.\n');
  }
  gh.set(35, { outage: 'error connecting to api.github.com' });
  const out = e.cb(...ADD, 'Umbrella');
  for (let n = 18; n < 40; n++) assert.match(out, new RegExp(`PR #${n} of demo\\.${n} [^\\n]*: error connecting`));
  assert.equal(reads(gh), 2);
  assert.match(out, /none of those it could read shows/);
});

test('a private repository needs no read, and past the limit the oldest PRs are left, and counted', (t) => {
  const { e, gh } = home(t);
  gh.visibility('PRIVATE', 'acme/hidden');
  past(e, 10, { repo: 'acme/hidden' });
  text(gh, 10, 'For Umbrella.\n');
  assert.doesNotMatch(e.cb(...ADD, 'Umbrella'), /PR/);
  assert.equal(reads(gh), 0);
  e.env['CALLBOARD_PAST_PRS'] = '25';
  for (let n = 20; n < 50; n++) {
    past(e, n);
    text(gh, n, n === 20 || n === 49 ? 'For Atlantis.\n' : 'Fine.\n');
  }
  const out = e.cb(...ADD, 'Atlantis');
  assert.equal(reads(gh), 2, 'twenty at a time');
  assert.match(out, /PR #49 of demo\.49/);
  assert.doesNotMatch(out, /PR #20 /);
  assert.match(out, /5 older PRs.*newest 25/);
});

test('asking whether a repository is public counts toward the questions asked of GitHub, and the PRs of those left are named', (t) => {
  const { e, gh } = home(t);
  gh.visibility('PRIVATE');
  for (let n = 2; n <= 104; n++) past(e, n, { repo: `acme/r${n}` });
  const out = e.cb(...ADD, 'Umbrella');
  assert.equal(gh.calls().filter((c) => c.startsWith('repo view') || c.startsWith('api graphql')).length, 100);
  assert.equal(out.match(/PR #\d+ of demo\.\d+ [^\n]*: the limit of 100 questions to GitHub was reached/g)?.length, 3, out);
  // What is known of a repository is not asked again, so trying again goes on from there.
  text(gh, 2, 'For Umbrella.\n');
  gh.visibility('PUBLIC', 'acme/r2');
  const again = e.cb(...ADD, 'Umbrella');
  assert.ok(again.includes(`PR #2 of demo.2 (${url(2, 'acme/r2')}), in the PR body:1`), again);
  assert.doesNotMatch(again, /limit of 100/);
});
