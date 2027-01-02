// Which commits the check for private names reads: every one that a push
// would give origin and that origin's base does not hold, whatever the local
// base holds, on a stack too, and against what GitHub has when a push goes
// out. No session: tasks converge seeded, with a fake gh and a bare origin.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Env } from './helpers.ts';
import { rows } from './helpers.ts';
import { openDb, type DB } from '../src/db.ts';
import { checkCommit, checkedThere } from '../src/privacy.ts';
import { q, type TaskRow } from '../src/store.ts';
import { exec, promptsOf, stack, type Stack } from './stack.ts';

/** One task, or two of a stack, with Umbrella marked private and main on GitHub, and as last fetched. */
function named(t: TestContext, n = 1): Stack {
  const s = stack(t, n);
  s.e.git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  s.e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Umbrella');
  return s;
}

/** A commit of the local main, which is not pushed. */
function onMain(e: Env, file: string, text: string): string {
  writeFileSync(join(e.repo, file), text);
  e.git('add', file);
  e.git('commit', '-qm', `Add ${file}`);
  return e.git('rev-parse', 'HEAD');
}

const ticks = (s: Stack, n = 3) => {
  for (let i = 0; i < n; i++) s.e.cb('tick');
};
const places = (e: Env, task: string) =>
  rows<{ hits_json: string }>(e, 'SELECT hits_json FROM private_checks WHERE task_id = ? ORDER BY checked_at, rowid', task).map((r) => (JSON.parse(r.hits_json) as { place: string }[]).map((h) => h.place));

test('a commit the local main holds and origin does not is checked before the push that would publish it', (t) => {
  const s = named(t);
  const c = onMain(s.e, 'plan.md', 'for Umbrella\n');
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  const place = `plan.md:1 in commit ${c.slice(0, 7)}`;
  assert.deepEqual(places(s.e, 'demo.1'), [[place]]);
  assert.ok(s.e.cb('attention').includes(place));
  const [told] = promptsOf(s.e, 'demo.1', 'private');
  assert.ok(told!.prompt.includes(place));
  // Resetting to where the branch left the local main would leave the name in.
  const from = s.e.git('rev-parse', 'origin/main');
  assert.ok(told!.prompt.includes(`git reset --soft ${from}`), told!.prompt);
  const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(own.status, 1, own.out);
  assert.ok(own.out.includes(place) && own.out.includes(`git reset --soft ${from.slice(0, 12)}`), own.out);
  for (const text of [told!.prompt, own.out, s.e.cb('log', 'demo.1')]) assert.doesNotMatch(text, /Umbrella/i);
});

test('the commits of the task below are checked for the one above too, and its author is not told to rewrite them', (t) => {
  const s = named(t, 2);
  s.e.cb('pref', 'unset', '--workspace', 'acme', 'privacy.names');
  s.start(1).converge({ files: [{ file: 'one.md', text: 'for Umbrella\n' }] });
  ticks(s, 1);
  const cut = s.e.git('rev-parse', 'feat/demo');
  s.gh.createNumber(8);
  const b = s.start(2);
  s.e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Umbrella');
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.deepEqual(places(s.e, 'demo.2'), [[`one.md:1 in commit ${cut.slice(0, 7)}`]]);
  const [told] = promptsOf(s.e, 'demo.2', 'private');
  assert.ok(told!.prompt.includes(`git reset --soft ${cut}`), told!.prompt);
  assert.match(told!.prompt, new RegExp(`The commits up to ${cut.slice(0, 12)} are not this task's own.*do not rewrite them`));
  assert.match(s.e.cbAt(b.worktree, 'private-check', '--task', 'demo.2').out, new RegExp(`The commits up to ${cut.slice(0, 12)} are not this task's own`));
});

test("a push goes only once GitHub's base holds what the check left out as published", (t) => {
  const s = named(t);
  const main = s.e.git('rev-parse', 'main');
  const c = onMain(s.e, 'plan.md', 'for Umbrella\n');
  // As after main was rewritten on GitHub to take the name out: this repository's copy still has it.
  s.e.git('update-ref', 'refs/remotes/origin/main', c);
  s.fetches(false);
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.deepEqual(places(s.e, 'demo.1'), [[`plan.md:1 in commit ${c.slice(0, 7)}`]]);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  assert.equal(s.there('main'), main);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
  // The author gets out of it while this repository's copy is still the old one: the check it runs finds what held the push,
  assert.ok(promptsOf(s.e, 'demo.1', 'private')[0]!.prompt.includes(`git reset --soft ${main}`));
  const check = () => s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(check().status, 1);
  assert.ok(check().out.includes(`git reset --soft ${main.slice(0, 12)}`), check().out);
  // also on a new commit that still stands on it,
  a.commit('one.md', '2\n');
  assert.equal(check().status, 1, check().out);
  // and is clean once the advice was followed.
  s.e.git('-C', a.worktree, 'reset', '-q', '--soft', main);
  s.e.git('-C', a.worktree, 'rm', '-q', '-f', 'plan.md');
  s.e.git('-C', a.worktree, 'commit', '-qm', 'The change');
  assert.equal(check().status, 0, check().out);
  a.submit();
  a.review('converged');
  ticks(s);
  assert.equal(s.there('feat/demo'), s.e.git('rev-parse', 'feat/demo'));
});

test('where GitHub has no such base, nothing is taken as published', (t) => {
  const s = named(t);
  const c = onMain(s.e, 'plan.md', 'for Umbrella\n');
  s.e.git('update-ref', 'refs/remotes/origin/main', c);
  s.e.git('--git-dir', s.gh.remote, 'update-ref', '-d', 'refs/heads/main');
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null);
  assert.deepEqual(places(s.e, 'demo.1'), [[`plan.md:1 in commit ${c.slice(0, 7)}`]]);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
  // No commit there to reset to or fetch: the author keeps to the task's own, and asks about the rest.
  const [told] = promptsOf(s.e, 'demo.1', 'private');
  a.commit('one.md', '2\n');
  const again = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(again.status, 1, again.out);
  for (const text of [told!.prompt, again.out]) {
    assert.match(text, new RegExp(`git reset --soft ${c.slice(0, 12)}`));
    assert.match(text, new RegExp(`The commits up to ${c.slice(0, 12)} are not this task's own`));
    assert.doesNotMatch(text, /git fetch origin main/);
  }
});

test("while GitHub's base cannot be fetched and holds nothing known here, the push waits, and goes once it can", (t) => {
  const s = named(t);
  const a = s.start(1);
  // Main moved on GitHub since, to a commit that is not here.
  const git = (...a: string[]) => s.e.git('--git-dir', s.gh.remote, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a);
  git('update-ref', 'refs/heads/main', git('commit-tree', '-p', 'main', '-m', 'Elsewhere', 'main^{tree}'));
  s.fetches(false);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null);
  assert.doesNotMatch(s.e.cb('attention'), /\[private-name\]/);
  assert.match(s.e.cb('log', 'demo.1'), /feat\/demo is not published yet: what the check for private names took as published is not known to be on GitHub/);
  s.fetches(true);
  ticks(s);
  assert.equal(s.there('feat/demo'), s.e.git('rev-parse', 'feat/demo'));
});

test('a check made with an older range counts only where it read as much; what the developer dismissed stays dismissed unless more is found', (t) => {
  const s = named(t);
  onMain(s.e, 'plan.md', 'for Umbrella\n');
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'off');
  ticks(s, 1);
  const before = places(s.e, 'demo.1');
  assert.equal(before[0]!.length, 1);
  // As an earlier Callboard recorded it: clean, with no word of where it began.
  exec(s.e, "UPDATE private_checks SET hits_json = '[]', read_from = NULL");
  ticks(s, 1);
  assert.deepEqual(places(s.e, 'demo.1'), before);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
  // Dismissed under the older range, with the same found: it stays so.
  s.e.cb('private-name', 'dismiss', 'demo.1');
  exec(s.e, 'UPDATE private_checks SET read_from = NULL');
  ticks(s, 1);
  assert.doesNotMatch(s.e.cb('attention'), /\[private-name\]/);
  // Dismissed with less found.
  exec(s.e, `UPDATE private_checks SET read_from = NULL, hits_json = '[{"place":"another","name":"Umbrella"}]'`);
  ticks(s, 1);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
});

/** Makes each git command whose arguments hold a text fail, as it does when its output is too long or an object cannot be read; null lets all through. once: only the next one. */
function failing(s: Stack): (args: string | null, once?: boolean) => void {
  const bin = join(s.e.dir, 'git-bin');
  const real = (s.e.env['PATH'] ?? process.env['PATH'])!;
  const file = join(bin, 'fail');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ -e '${file}' ]; then case "$*" in *"$(cat '${file}')"*) [ ! -e '${file}-once' ] || rm '${file}' '${file}-once'; echo 'fatal: unable to read Umbrella' >&2; exit 128;; esac; fi\nPATH='${real}' exec git "$@"\n`, { mode: 0o755 });
  s.e.env['PATH'] = `${bin}${delimiter}${real}`;
  return (args, once = false) => {
    for (const f of [file, `${file}-once`]) rmSync(f, { force: true });
    if (args !== null) writeFileSync(file, args);
    if (once) writeFileSync(`${file}-once`, '');
  };
}

for (const [what, args] of [['the list of commits', 'rev-list --parents'], ["a commit's changes", 'show --format='], ['the messages', 'log -z --format=%H%x00%B'], ['who made the commits', 'log -z --format=%H%x00%an'], ['where origin is', 'remote get-url origin']] as const) {
  test(`while git cannot read ${what}, no check is recorded as clean, the push waits and says why, and it goes once git can`, (t) => {
    const s = named(t);
    const a = s.start(1);
    const fail = failing(s);
    fail(args);
    a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
    ticks(s);
    assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
    assert.deepEqual(places(s.e, 'demo.1'), []);
    const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
    assert.notEqual(own.status, 0, own.out);
    assert.match(own.out, /could not read/);
    assert.doesNotMatch(own.out, /No private names found|not pushed anywhere/);
    const log = s.e.cb('log', 'demo.1');
    assert.equal(log.match(/could not be checked for private names/g)?.length, 1, log);
    assert.match(s.e.cb('attention'), /\[private-name\][^]*could not be checked for private names/);
    for (const text of [log, own.out, s.e.cb('attention', '--workspace', 'acme')]) assert.doesNotMatch(text, /Umbrella/i);
    // Its author hears nothing of it: there is nothing to remove.
    assert.deepEqual(promptsOf(s.e, 'demo.1', 'private'), []);
    fail(null);
    ticks(s);
    // Whether a draft may open before the approval is settled when the round is first seen, and with no origin to read it may not.
    if (args.startsWith('remote')) {
      s.e.cb('answer', `Q${a.askPrBody().id}`, '--approve');
      ticks(s);
    }
    assert.equal(s.there('feat/demo'), s.e.git('rev-parse', 'feat/demo'));
    assert.doesNotMatch(s.e.cb('attention'), /\[private-name\]/);
    assert.equal(s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1').status, 0);
  });
}

test('while git cannot say where a branch left its base, every commit is read', (t) => {
  const s = named(t);
  const c = onMain(s.e, 'plan.md', 'for Umbrella\n');
  const a = s.start(1);
  a.commit('one.md', '1\n');
  failing(s)('merge-base');
  const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(own.status, 1, own.out);
  assert.ok(own.out.includes(`plan.md:1 in commit ${c.slice(0, 7)}`));
});

test('a merge whose changes cannot be read either way is not taken for clean', (t) => {
  const s = named(t);
  const a = s.start(1);
  a.commit('one.md', '1\n');
  onMain(s.e, 'other.md', '2\n');
  s.e.git('-C', a.worktree, 'merge', '-q', '--no-edit', 'main');
  const fail = failing(s);
  // Read against its first parent instead, as with an older git.
  fail('show --remerge-diff');
  assert.equal(s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1').status, 0);
  fail('--unified=0');
  assert.equal(s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1').status, 2);
});

test('one failure to read where origin is does not pass for a repository with none', (t) => {
  const s = named(t);
  const a = s.start(1);
  a.commit('one.md', 'for Umbrella\n');
  failing(s)('remote get-url origin', true);
  const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(own.status, 1, own.out);
});

/** The last check before a push, by itself: a commit on one that only this repository's copy of origin's main holds, with the name in it, checked clean by that copy. main: GitHub's. */
function lastCheck(t: TestContext, fn: (x: { db: DB; task: TaskRow; commit: string; main: string; fail: ReturnType<typeof failing> }) => void): void {
  const s = named(t);
  const main = s.e.git('rev-parse', 'main');
  const c = onMain(s.e, 'plan.md', 'for Umbrella\n');
  const a = s.start(1);
  s.e.git('update-ref', 'refs/remotes/origin/main', c);
  a.commit('one.md', '1\n');
  const commit = s.e.git('rev-parse', 'feat/demo');
  const fail = failing(s);
  const path = process.env['PATH'];
  process.env['PATH'] = s.e.env['PATH'];
  const db = openDb(join(s.e.home, 'callboard.db'));
  try {
    const task = q.task(db, 'demo.1')!;
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('visibility:acme/demo', ?)").run(`public ${new Date().toISOString()}`);
    assert.equal(checkCommit(db, task, commit)!.hits_json, '[]');
    fn({ db, task, commit, main, fail });
  } finally {
    db.close();
    process.env['PATH'] = path;
  }
}

test('a name first found by the last check before a push holds it, when that check read every commit', (t) => {
  lastCheck(t, ({ db, task, commit, main, fail }) => {
    fail('merge-base');
    assert.equal(checkedThere(db, task, commit, () => main, () => {}), false);
    assert.notEqual(checkCommit(db, task, commit)!.hits_json, '[]');
  });
});

test('one failure to read where origin is, in the last check before a push, does not let it go', (t) => {
  lastCheck(t, ({ db, task, commit, main, fail }) => {
    fail('remote get-url origin', true);
    assert.equal(checkedThere(db, task, commit, () => main, () => {}), false);
  });
});

test("the last check before a push asks git whether GitHub's base holds what it left out, whatever was kept of that", (t) => {
  lastCheck(t, ({ db, task, commit, main }) => {
    db.exec("CREATE TEMP TRIGGER lose AFTER INSERT ON settings WHEN NEW.key LIKE 'base_there:%' BEGIN DELETE FROM settings WHERE key = NEW.key; END");
    assert.equal(checkedThere(db, task, commit, () => main, () => {}), false);
    assert.equal(checkCommit(db, task, commit)!.hits_json, '[]', 'the check itself still goes by the copy here');
  });
});

test('where neither this repository nor GitHub has the base, the author is told what to do when it cannot be fetched', (t) => {
  const s = named(t);
  onMain(s.e, 'plan.md', 'for Umbrella\n');
  const a = s.start(1);
  s.e.git('update-ref', '-d', 'refs/remotes/origin/main');
  s.e.git('--git-dir', s.gh.remote, 'update-ref', '-d', 'refs/heads/main');
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null);
  const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(own.status, 1, own.out);
  for (const text of [promptsOf(s.e, 'demo.1', 'private')[0]!.prompt, own.out]) {
    assert.match(text, /git fetch origin main, then git reset --soft/);
    assert.match(text, /If origin\/main cannot be fetched, or a name is in a commit that is not this task's own, do not rewrite it: ask the developer with callboard ask --task demo\.1 /);
  }
});

test("a name in a commit's author or committer holds the push, which says which of them and how to go on", (t) => {
  const s = named(t);
  const a = s.start(1);
  // As with a developer whose own address holds it: one commit made with it, and one only committed with it.
  const as = (...o: string[]) => s.e.git('-C', a.worktree, ...o, 'commit', '-q', '--allow-empty', '-m', 'A step');
  const head = () => s.e.git('rev-parse', '--short=7', 'feat/demo');
  as('-c', 'author.email=dana@umbrella.example');
  const authored = head();
  as('-c', 'committer.name=Umbrella Builds');
  const committed = head();
  // The newest first, as git lists them.
  const held = [`the committer of commit ${committed}`, `the author of commit ${authored}`];
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(places(s.e, 'demo.1'), [held]);
  const item = s.e.cb('attention');
  for (const place of held) assert.ok(item.includes(place), item);
  assert.match(item, /git config user\.name, user\.email/);
  assert.match(item, /callboard private-name dismiss demo\.1/);
  const [told] = promptsOf(s.e, 'demo.1', 'private');
  const own = s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.equal(own.status, 1, own.out);
  for (const text of [told!.prompt, own.out]) {
    for (const place of held) assert.ok(text.includes(place), text);
    assert.match(text, /do not choose another identity yourself: ask the developer/);
  }
  for (const text of [told!.prompt, own.out, s.e.cb('log', 'demo.1'), s.e.cb('attention', '--workspace', 'acme')]) assert.doesNotMatch(text, /Umbrella/i);
  // The developer says it may be published, as their own address may.
  s.e.cb('private-name', 'dismiss', 'demo.1');
  ticks(s);
  assert.equal(s.there('feat/demo'), s.e.git('rev-parse', 'feat/demo'));
});

test('a control character in an identity or a message hides no name from the check', (t) => {
  const s = named(t);
  const a = s.start(1);
  const head = () => s.e.git('rev-parse', '--short=7', 'feat/demo');
  s.e.git('-C', a.worktree, '-c', 'author.name=One\x01Two', '-c', 'committer.email=dana@umbrella.example', 'commit', '-q', '--allow-empty', '-m', 'A step');
  const made = head();
  s.e.git('-C', a.worktree, 'commit', '-q', '--allow-empty', '-m', 'One\x01for Umbrella');
  const said = head();
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(places(s.e, 'demo.1'), [[`the message of commit ${said}`, `the committer of commit ${made}`]]);
});

test('an accented name is found in an author, a message, and a path, whatever the developer set git to print', (t) => {
  const s = named(t);
  s.e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Renée');
  const a = s.start(1);
  for (const [k, v] of [['i18n.logOutputEncoding', 'CP1252'], ['core.quotePath', 'true']] as const) s.e.git('config', k, v);
  const head = () => s.e.git('rev-parse', '--short=7', 'feat/demo');
  s.e.git('-C', a.worktree, '-c', 'author.name=Renée Example', 'commit', '-q', '--allow-empty', '-m', 'A step');
  const made = head();
  s.e.git('-C', a.worktree, 'commit', '-q', '--allow-empty', '-m', 'For Renée');
  const said = head();
  a.converge({ files: [{ file: 'renée.md', text: '1\n', message: 'The change' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(places(s.e, 'demo.1'), [[`the path <private>.md in commit ${head()}`, `the message of commit ${said}`, `the author of commit ${made}`]]);
});

test('a name in the path of an empty, a binary, or a renamed file holds the push, and one in a deleted path does not', (t) => {
  const s = named(t);
  // A name that main has on GitHub already, which the branch only takes away.
  onMain(s.e, 'umbrella-old.md', 'old\n');
  s.e.git('push', '-q', s.gh.remote, 'main');
  s.e.git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const a = s.start(1);
  const git = (...o: string[]) => s.e.git('-C', a.worktree, ...o);
  const commit = (msg: string) => {
    git('add', '-A');
    git('commit', '-q', '-m', msg);
    return s.e.git('rev-parse', '--short=7', 'feat/demo');
  };
  writeFileSync(join(a.worktree, 'umbrella-empty.md'), '');
  const empty = commit('One');
  writeFileSync(join(a.worktree, 'umbrella.png'), 'x\0y');
  const binary = commit('Two');
  git('mv', 'umbrella-empty.md', 'umbrella notes.md');
  const renamed = commit('Three');
  git('rm', '-q', 'umbrella-old.md');
  commit('Four');
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(places(s.e, 'demo.1'), [[`the path <private>-empty.md in commit ${empty}`, `the path <private>.png in commit ${binary}`, `the path <private> notes.md in commit ${renamed}`]]);
});

test('an added line that reads as a file header in the diff is read as the text it is', (t) => {
  const s = named(t);
  const a = s.start(1);
  // In the diff these are +++ /dev/null, +++ Umbrella, and +for Umbrella.
  a.converge({ files: [{ file: 'notes.md', text: '++ /dev/null\n++ Umbrella\nfor Umbrella\n', message: 'The change' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  const at = s.e.git('rev-parse', '--short=7', 'feat/demo');
  assert.deepEqual(places(s.e, 'demo.1'), [[`notes.md:2 in commit ${at}`, `notes.md:3 in commit ${at}`]]);
});

test('the added lines of a file git shows no diff of are read: one marked -diff, a binary one, and text in UTF-16', (t) => {
  const s = named(t);
  const a = s.start(1);
  // Git reads attributes where the check runs, in the task's repository.
  writeFileSync(join(s.e.repo, '.git', 'info', 'attributes'), '*.lock -diff\n');
  const files: [string, string | Buffer][] = [
    ['deps.lock', 'one\nfor Umbrella\n'], ['logo.bin', 'x\0y\nmade by umbrella\0z'],
    ['strings.txt', Buffer.from('\ufeffone\r\nfor Umbrella\r\n', 'utf16le')], ['clean.bin', 'x\0y'],
  ];
  for (const [file, text] of files) writeFileSync(join(a.worktree, file), text);
  s.e.git('-C', a.worktree, 'add', '-A');
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  const at = s.e.git('rev-parse', '--short=7', 'feat/demo');
  assert.deepEqual(places(s.e, 'demo.1'), [['deps.lock:2', 'logo.bin:2', 'strings.txt:2'].map((p) => `${p} in commit ${at}`)]);
});

test('a file is read as it is, whatever converter the developer set for its diff, and however many times it holds a name', (t) => {
  const s = named(t);
  const a = s.start(1);
  writeFileSync(join(s.e.repo, '.git', 'info', 'attributes'), '*.bin diff=hide\n');
  // A converter that says nothing of the file.
  s.e.git('config', 'diff.hide.textconv', 'true');
  const commit = (file: string, text: string) => {
    writeFileSync(join(a.worktree, file), text);
    s.e.git('-C', a.worktree, 'add', '-A');
    s.e.git('-C', a.worktree, 'commit', '-qm', 'A step');
    return s.e.git('rev-parse', '--short=7', 'feat/demo');
  };
  const hidden = commit('data.bin', '\0Umbrella\n');
  const check = () => s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  assert.ok(check().out.includes(`  - data.bin:1 in commit ${hidden}\n`), check().out);
  const many = commit('many.dat', '\0Umbrella\n'.repeat(150_000));
  a.submit();
  a.review('converged');
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  const [found] = places(s.e, 'demo.1');
  // The first lines of each file, and how many more.
  assert.deepEqual(found, [`data.bin:1 in commit ${hidden}`, ...Array.from({ length: 20 }, (_, i) => `many.dat:${i + 1} in commit ${many}`), `many.dat, 149980 more lines in commit ${many}`]);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
  const [told] = promptsOf(s.e, 'demo.1', 'private');
  assert.ok(told!.prompt.length < 20_000, `the prompt has ${told!.prompt.length} characters`);
});

test('a commit too large for one answer of git is read in parts, and a file too large by itself holds the push and is named', (t) => {
  const s = named(t);
  const a = s.start(1);
  // A limit of 1 MB in place of 64, to keep the files small.
  s.e.env['CALLBOARD_GIT_ANSWER_MB'] = '1';
  const big = (file: string | Buffer, kb: number) => writeFileSync(Buffer.concat([Buffer.from(`${a.worktree}/`), Buffer.from(file)]), Buffer.alloc(kb * 1024, 'x'));
  const check = () => s.e.cbAt(a.worktree, 'private-check', '--task', 'demo.1');
  const commit = (file: string, text: string) => {
    s.e.git('-C', a.worktree, 'add', '-A');
    a.commit(file, text);
    return s.e.git('rev-parse', '--short=7', 'feat/demo');
  };
  for (const f of ['a.bin', 'b.bin']) big(f, 600);
  const parts = commit('notes.md', 'for Umbrella\n');
  const found = check();
  assert.equal(found.status, 1, found.out);
  assert.ok(found.out.includes(`  - notes.md:1 in commit ${parts}\n`), found.out);
  s.e.git('-C', a.worktree, 'reset', '-q', '--soft', 'main');
  const clean = commit('notes.md', 'for no one\n');
  assert.equal(check().status, 0, clean);

  big('umbrella big.bin', 1100);
  // A path that is not UTF-8, which cannot be given back to git.
  big(Buffer.from('caf\xe9.bin', 'latin1'), 1);
  const whole = commit('notes.md', 'for someone\n');
  a.submit();
  a.review('converged');
  ticks(s);
  assert.equal(s.there('feat/demo'), null, 'nothing was pushed');
  const why = `<private> big.bin in commit ${whole}: it is more than 1 MB; caf\ufffd.bin in commit ${whole}: its path is not UTF-8`;
  const item = s.e.cb('attention');
  assert.ok(item.includes(why), item);
  assert.match(item, /take it out of the commits that add it/);
  assert.equal(check().status, 2);
  assert.ok(check().out.includes(why), check().out);
});

test('a clean signed commit goes out where the developer has git log show signatures', (t) => {
  const s = named(t);
  // A stand-in for gpg, which signs and verifies anything.
  const gpg = join(s.e.dir, 'gpg');
  writeFileSync(gpg, `#!/bin/sh\ncase "$*" in *--verify*) echo 'gpg: Good signature' >&2; echo '[GNUPG:] GOODSIG 1 T';; *) cat > /dev/null; printf '\\n[GNUPG:] SIG_CREATED \\n' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n';; esac\n`, { mode: 0o755 });
  for (const [k, v] of [['gpg.program', gpg], ['commit.gpgSign', 'true'], ['log.showSignature', 'true']] as const) s.e.git('config', k, v);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  assert.match(s.e.git('cat-file', 'commit', 'feat/demo'), /^gpgsig /m);
  ticks(s);
  assert.equal(s.there('feat/demo'), s.e.git('rev-parse', 'feat/demo'), s.e.cb('attention'));
});

test('no scoped view of a held identity shows another listed name that is in the folder', (t) => {
  const s = named(t);
  const a = s.start(1);
  // The folder's own name, which no commit holds.
  const folder = s.e.repo.split('/').at(-1)!;
  s.e.cb('pref', 'add', '--workspace', 'acme', 'privacy.names', folder);
  s.e.git('config', 'user.email', 'dana@umbrella.example');
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s, 1);
  const item = /\[private-name\][^]*?(?=\n *\d+\. \[|\n\n|$)/.exec(s.e.cb('attention', '--workspace', 'acme'))![0];
  assert.match(item, /the author of commit/);
  assert.ok(!item.includes(s.e.repo), item);
});

test('a commit checked before authors were read is checked again, and a dismissal of it stands unless more is found', (t) => {
  const s = named(t);
  const a = s.start(1);
  s.e.git('config', 'user.email', 'dana@umbrella.example');
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'off');
  ticks(s, 1);
  const found = places(s.e, 'demo.1');
  assert.equal(found[0]?.length, 2);
  // As an earlier Callboard recorded it: by the list of names alone, and clean.
  const old = "names_key = substr(names_key, 1, 16)";
  exec(s.e, `UPDATE private_checks SET ${old}, hits_json = '[]'`);
  ticks(s, 1);
  assert.deepEqual(places(s.e, 'demo.1'), found);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
  s.e.cb('private-name', 'dismiss', 'demo.1');
  exec(s.e, `UPDATE private_checks SET ${old}`);
  ticks(s, 1);
  assert.doesNotMatch(s.e.cb('attention'), /\[private-name\]/);
});

test('a dismissal from before a file had its later lines counted stands, unless there are more of them', (t) => {
  const s = named(t);
  const a = s.start(1);
  s.e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'off');
  a.converge({ files: [{ file: 'one.md', text: 'for Umbrella\n'.repeat(22) }] });
  ticks(s, 1);
  const at = s.e.git('rev-parse', '--short=7', 'feat/demo');
  assert.equal(places(s.e, 'demo.1')[0]!.at(-1), `one.md, 2 more lines in commit ${at}`);
  // As an earlier Callboard recorded it: each line by itself, and dismissed.
  const before = (lines: number) => exec(s.e, `UPDATE private_checks SET names_key = substr(names_key, 1, 16) || '+people', dismissed_at = '2026-12-01T00:00:00.000Z',
    hits_json = '${JSON.stringify(Array.from({ length: lines }, (_, i) => ({ place: `one.md:${i + 1} in commit ${at}`, name: 'Umbrella' })))}'`);
  before(22);
  ticks(s, 1);
  assert.doesNotMatch(s.e.cb('attention'), /\[private-name\]/);
  before(21);
  ticks(s, 1);
  assert.match(s.e.cb('attention'), /\[private-name\]/);
});
